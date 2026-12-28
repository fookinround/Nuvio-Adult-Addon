import type { TorBoxCloudItem } from '../debrid/torbox';
import { getMinMatchScore, scoreCandidate } from '../indexers/queryBuilder';
import {
  mediaItemToMetaPreview,
  normalizeMovieTitleKey,
  normalizeSceneDedupKey,
} from '../providers/metadata';
import { StashDbClient } from '../providers/stashdb';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import type { VerifiedLibrary, VerifiedSceneRecord } from './library';
import type { VerifiedMovieRecord, VerifiedMoviesLibrary } from './moviesLibrary';
import type { PlayableStreamEntry } from './playableIndex';

const CLOUD_META_CACHE_KEY = 'cloud_meta_cache_v1';
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const ISOLATE_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 600;

export interface CloudMetaCacheEntry {
  preview?: MetaPreview;
  cast?: string[];
  director?: string[];
  releaseDate?: string;
  resolvedFrom: 'stash' | 'tpdb' | 'miss';
  updatedAt: number;
}

interface CloudMetaCacheStore {
  entries: Record<string, CloudMetaCacheEntry>;
  updatedAt: number;
}

let isolateCache: { kv: KVNamespace; data: CloudMetaCacheStore; loadedAt: number } | null = null;

export function resetCloudMetaCacheForTest(): void {
  isolateCache = null;
}

/**
 * Safely decodes URL-encoded filenames (e.g. `MatureNL%2026%2012%2006...`) without throwing on stray `%`.
 */
export function decodeCloudName(raw: string): string {
  if (!raw) return '';
  let out = raw;
  if (/%[0-9a-fA-F]{2}/.test(out)) {
    try {
      out = decodeURIComponent(out);
    } catch {
      out = out.replace(/%20/g, ' ');
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function cleanCloudDisplayTitle(raw: string): string {
  const decoded = decodeCloudName(raw);
  const cleaned = decoded
    .replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '')
    .replace(/\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|HEVC|x264|x265|WEB-?DL|DVDRip|BDRip|REMASTERED|REQ|RQ)\b.*/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || decoded || raw;
}

export interface ParsedCloudRelease {
  decoded: string;
  studio?: string;
  date?: string; // YYYY-MM-DD
  cleanQuery: string;
  likelyMovie: boolean;
}

export function parseCloudRelease(raw: string): ParsedCloudRelease {
  const decoded = decodeCloudName(raw);
  let date: string | undefined;
  let studio: string | undefined;

  // Match YY.MM.DD / YYYY.MM.DD (with spaces, dots, hyphens, underscores)
  const ymd = decoded.match(/(?:^|[.\-\s_])(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2})(?:$|[.\-\s_])/);
  if (ymd) {
    let year = Number.parseInt(ymd[1], 10);
    const month = Number.parseInt(ymd[2], 10);
    const day = Number.parseInt(ymd[3], 10);
    if (year < 100) year += 2000;
    if (year >= 1995 && year <= 2035 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const prefix = decoded
        .slice(0, ymd.index ?? 0)
        .replace(/[\[\]()]/g, '')
        .replace(/[._-]+/g, ' ')
        .trim();
      if (prefix && prefix.split(/\s+/).length <= 3 && prefix.length >= 3) {
        studio = prefix;
      }
    }
  }

  // Match DD.MM.YYYY
  if (!date) {
    const dmy = decoded.match(/(?:^|[.\-\s_])(\d{2})[.\-\s_](\d{2})[.\-\s_](20\d{2})(?:$|[.\-\s_])/);
    if (dmy) {
      const day = Number.parseInt(dmy[1], 10);
      const month = Number.parseInt(dmy[2], 10);
      const year = Number.parseInt(dmy[3], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }

  // Handle "Studio - Performer - Title" format when no date stamp exists
  if (!studio && decoded.includes(' - ')) {
    const first = decoded.split(' - ')[0].trim();
    if (first.length >= 3 && first.split(/\s+/).length <= 3) {
      studio = first;
    }
  }

  const withoutDates = decoded
    .replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b\d{2,4}[.\-\s_]\d{2}[.\-\s_]\d{2,4}\b/g, ' ')
    .replace(
      /\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|AVI|WMV|HEVC|x264|x265|H\.?264|H\.?265|WEB[\s._-]*DL|WEBRip|DVDRip|DVDR|BDRip|XviD|FullHD|REMASTERED|Split[\s._-]*Scenes?|P2P|WRB|KTR|XC|XVX|IEVA|REQ|RQ)\b.*/i,
      ' '
    )
    .replace(/\b(199\d|20[0-3]\d)\b/g, ' ')
    .replace(/[._\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let cleanQuery = withoutDates;
  if (studio && cleanQuery.toLowerCase().startsWith(studio.toLowerCase())) {
    const stripped = cleanQuery.slice(studio.length).trim();
    if (stripped.length >= 4) cleanQuery = stripped;
  }

  // Keep up to 6 meaningful tokens for StashDB / TPDB lookup
  cleanQuery = cleanQuery.split(/\s+/).slice(0, 6).join(' ').trim();
  const hasDvdSignal = /\b(dvd|dvdr|dvdrip|bdrip|vol\.?|volume|full\s*movie)\b/i.test(decoded);
  const likelyMovie = !date || hasDvdSignal;

  return { decoded, studio, date, cleanQuery, likelyMovie };
}

export async function loadCloudMetaCache(
  kv?: KVNamespace,
  opts: { bypassCache?: boolean } = {}
): Promise<CloudMetaCacheStore> {
  if (!kv) return { entries: {}, updatedAt: 0 };
  const now = Date.now();
  if (
    !opts.bypassCache &&
    isolateCache &&
    isolateCache.kv === kv &&
    now - isolateCache.loadedAt < ISOLATE_TTL_MS
  ) {
    return isolateCache.data;
  }
  try {
    const raw = (await kv.get(CLOUD_META_CACHE_KEY, 'json')) as Partial<CloudMetaCacheStore> | null;
    const data: CloudMetaCacheStore = {
      entries: raw?.entries && typeof raw.entries === 'object' ? raw.entries : {},
      updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : 0,
    };
    isolateCache = { kv, data, loadedAt: now };
    return data;
  } catch {
    return { entries: {}, updatedAt: 0 };
  }
}

export async function saveCloudMetaCache(
  kv: KVNamespace | undefined,
  updates: Record<string, CloudMetaCacheEntry>
): Promise<void> {
  if (!kv || Object.keys(updates).length === 0) return;
  try {
    const now = Date.now();
    const cur = await loadCloudMetaCache(kv, { bypassCache: true });
    const merged: Record<string, CloudMetaCacheEntry> = { ...cur.entries, ...updates };
    const kept = Object.entries(merged)
      .filter(([, v]) => {
        if (!v) return false;
        const ttl = v.resolvedFrom === 'miss' ? MISS_TTL_MS : HIT_TTL_MS;
        return now - v.updatedAt <= ttl;
      })
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_CACHE_ENTRIES);
    const next: CloudMetaCacheStore = { entries: Object.fromEntries(kept), updatedAt: now };
    await kv.put(CLOUD_META_CACHE_KEY, JSON.stringify(next));
    isolateCache = { kv, data: next, loadedAt: now };
  } catch {
    // Non-fatal
  }
}

function sceneRecordToMediaItem(s: VerifiedSceneRecord): NormalizedMediaItem {
  return {
    id: s.rawId,
    source: s.id.startsWith('tpdb:') ? 'tpdb' : 'stash',
    kind: 'scene',
    title: s.preview.name,
    date: s.date,
    site: s.studioName ? { id: s.studioId || '', source: 'stash', name: s.studioName } : undefined,
    performers: (s.performerNames || []).map((name, i) => ({
      id: s.performerIds?.[i] || String(i),
      source: 'stash',
      name,
      gender: 'FEMALE',
    })),
    tags: s.tags || [],
  };
}

function movieRecordToMediaItem(m: VerifiedMovieRecord): NormalizedMediaItem {
  return {
    id: m.id.split(':').slice(2).join(':'),
    source: 'tpdb',
    kind: 'movie',
    title: m.preview.name,
    date: m.date,
    site: m.studioName ? { id: '', source: 'tpdb', name: m.studioName } : undefined,
    performers: [],
    tags: m.tags || [],
  };
}

function isDateClose(a?: string, b?: string, maxDays = 10): boolean {
  if (!a || !b || a.length < 10 || b.length < 10) return false;
  const tA = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const tB = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(tA) || Number.isNaN(tB)) return false;
  return Math.abs(tA - tB) <= maxDays * 86_400_000;
}

export interface LocalCloudMatch {
  type: 'movie' | 'scene';
  preview: MetaPreview;
  cast?: string[];
  director?: string[];
  releaseDate?: string;
}

/**
 * Matches a TorBox Cloud item locally in <5ms using:
 * 1) `playable_index_v2` exact `torboxId` mapping
 * 2) Normalized title key matching against KV movies & scenes
 * 3) Strict `scoreCandidate` matching on date-close scenes (handles Studio+Date+Performer!)
 */
export function matchCloudItemLocally(
  item: TorBoxCloudItem,
  sceneLib: VerifiedLibrary,
  moviesLib: VerifiedMoviesLibrary,
  playableEntries?: Record<string, PlayableStreamEntry[]>,
  torboxIdMap?: Map<number, string>
): LocalCloudMatch | null {
  const decodedName = decodeCloudName(item.name);
  const displayTitle = cleanCloudDisplayTitle(decodedName);
  const parsed = parseCloudRelease(decodedName);

  // 1. Exact torboxId lookup via playable_index_v2
  let mappedMediaId = torboxIdMap?.get(item.id);
  if (!mappedMediaId && playableEntries) {
    for (const [mediaId, list] of Object.entries(playableEntries)) {
      if (list.some((e) => e.torboxId === item.id)) {
        mappedMediaId = mediaId;
        break;
      }
    }
  }
  if (mappedMediaId) {
    const movie = moviesLib.movies.find((m) => m.id === mappedMediaId);
    if (movie?.preview.poster) {
      return {
        type: 'movie',
        preview: { ...movie.preview, type: 'movie', posterShape: 'poster' },
        director: movie.studioName ? [movie.studioName] : undefined,
        releaseDate: movie.date,
      };
    }
    const scene = sceneLib.scenes.find((s) => s.id === mappedMediaId);
    if (scene?.preview.poster || scene?.preview.background) {
      return {
        type: 'scene',
        preview: { ...scene.preview, type: 'series', posterShape: 'landscape' },
        cast: scene.performerNames,
        director: scene.studioName ? [scene.studioName] : undefined,
        releaseDate: scene.date,
      };
    }
  }

  // 2. Normalized title substring match (fast, covers Full Movies & exact titles)
  const movieKey = normalizeMovieTitleKey(displayTitle);
  if (movieKey.length >= 6) {
    const matchedMovie = moviesLib.movies.find((m) => {
      if (!m.preview.poster) return false;
      const mk = normalizeMovieTitleKey(m.preview.name);
      return mk.length >= 6 && (movieKey.includes(mk) || mk.includes(movieKey));
    });
    if (matchedMovie) {
      return {
        type: 'movie',
        preview: { ...matchedMovie.preview, type: 'movie', posterShape: 'poster' },
        director: matchedMovie.studioName ? [matchedMovie.studioName] : undefined,
        releaseDate: matchedMovie.date,
      };
    }
  }

  const sceneKey = normalizeSceneDedupKey(displayTitle);
  if (sceneKey.length >= 6) {
    const matchedScene = sceneLib.scenes.find((s) => {
      if (!s.preview.poster && !s.preview.background) return false;
      const sk = normalizeSceneDedupKey(s.preview.name);
      return sk.length >= 6 && (sceneKey.includes(sk) || sk.includes(sceneKey));
    });
    if (matchedScene) {
      return {
        type: 'scene',
        preview: { ...matchedScene.preview, type: 'series', posterShape: 'landscape' },
        cast: matchedScene.performerNames,
        director: matchedScene.studioName ? [matchedScene.studioName] : undefined,
        releaseDate: matchedScene.date,
      };
    }
  }

  // 3. Date + Studio + Performer scoreCandidate match against KV scenes (0 API calls!)
  if (parsed.date) {
    let bestScene: VerifiedSceneRecord | null = null;
    let bestScore = 0;
    for (const s of sceneLib.scenes) {
      if (!s.preview.poster && !s.preview.background) continue;
      if (!isDateClose(parsed.date, s.date, 10)) continue;
      const sc = scoreCandidate(decodedName, sceneRecordToMediaItem(s));
      if (sc >= 55 && sc > bestScore) {
        bestScore = sc;
        bestScene = s;
      }
    }
    if (bestScene) {
      return {
        type: 'scene',
        preview: { ...bestScene.preview, type: 'series', posterShape: 'landscape' },
        cast: bestScene.performerNames,
        director: bestScene.studioName ? [bestScene.studioName] : undefined,
        releaseDate: bestScene.date,
      };
    }
  }

  // 4. Tighter scoreCandidate fallback for undated movies whose title didn't match substring
  if (parsed.likelyMovie && movieKey.length >= 4) {
    const firstWord = movieKey.split(' ')[0];
    let bestMovie: VerifiedMovieRecord | null = null;
    let bestScore = 0;
    for (const m of moviesLib.movies) {
      if (!m.preview.poster) continue;
      const mk = normalizeMovieTitleKey(m.preview.name);
      if (!mk.includes(firstWord)) continue;
      const sc = scoreCandidate(decodedName, movieRecordToMediaItem(m));
      if (sc >= 65 && sc > bestScore) {
        bestScore = sc;
        bestMovie = m;
      }
    }
    if (bestMovie) {
      return {
        type: 'movie',
        preview: { ...bestMovie.preview, type: 'movie', posterShape: 'poster' },
        director: bestMovie.studioName ? [bestMovie.studioName] : undefined,
        releaseDate: bestMovie.date,
      };
    }
  }

  return null;
}

/**
 * Looks up real metadata & artwork for an unmatched TorBox Cloud release via StashDB / ThePornDB.
 * Uses strict `scoreCandidate` verification so we never attach the wrong thumbnail.
 */
export async function resolveCloudItemRemote(
  config: ResolvedConfig,
  item: TorBoxCloudItem
): Promise<CloudMetaCacheEntry> {
  const now = Date.now();
  const parsed = parseCloudRelease(item.name);
  if (parsed.cleanQuery.length < 3) {
    return { resolvedFrom: 'miss', updatedAt: now };
  }

  const stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);

  // Build focused query variants: e.g. "Studio Performer", "Performer", "Clean title"
  const queries: string[] = [];
  if (parsed.studio && parsed.cleanQuery) {
    queries.push(`${parsed.studio} ${parsed.cleanQuery.split(/\s+/).slice(0, 2).join(' ')}`);
  }
  queries.push(parsed.cleanQuery);
  const shortQ = parsed.cleanQuery.split(/\s+/).slice(0, 2).join(' ');
  if (shortQ.length >= 4 && !queries.includes(shortQ)) queries.push(shortQ);

  const pickBest = (hits: NormalizedMediaItem[]): NormalizedMediaItem | null => {
    let best: NormalizedMediaItem | null = null;
    let bestScore = 0;
    for (const h of hits) {
      if (!h.poster && !h.background) continue;
      const sc = scoreCandidate(parsed.decoded, h);
      if (sc >= getMinMatchScore(h) && sc > bestScore) {
        bestScore = sc;
        best = h;
      }
    }
    return best;
  };

  // Try StashDB scenes first when release has a scene date
  if (stash.isConfigured && !parsed.likelyMovie) {
    for (const q of queries.slice(0, 2)) {
      const hits = await stash.listScenes({ q, perPage: 8 }).catch(() => []);
      const match = pickBest(hits);
      if (match) {
        return {
          preview: { ...mediaItemToMetaPreview(match), type: 'series', posterShape: 'landscape' },
          cast: match.performers.map((p) => p.name),
          director: match.site?.name ? [match.site.name] : undefined,
          releaseDate: match.date,
          resolvedFrom: 'stash',
          updatedAt: now,
        };
      }
    }
  }

  // Try ThePornDB (movies if likelyMovie, else scenes)
  if (tpdb.isConfigured) {
    for (const q of queries.slice(0, 2)) {
      const hits = parsed.likelyMovie
        ? await tpdb.listMovies({ q, perPage: 8 }).catch(() => [])
        : await tpdb.listScenes({ q, perPage: 8 }).catch(() => []);
      const match = pickBest(hits);
      if (match) {
        const isMovie = match.kind === 'movie';
        return {
          preview: {
            ...mediaItemToMetaPreview(match),
            type: isMovie ? 'movie' : 'series',
            posterShape: isMovie ? 'poster' : 'landscape',
          },
          cast: match.performers.map((p) => p.name),
          director: match.site?.name ? [match.site.name] : undefined,
          releaseDate: match.date,
          resolvedFrom: 'tpdb',
          updatedAt: now,
        };
      }
    }
    // Secondary fallback: if scene had no TPDB scene hit, try StashDB (or vice versa)
    if (stash.isConfigured && parsed.likelyMovie) {
      const hits = await stash.listScenes({ q: queries[0], perPage: 8 }).catch(() => []);
      const match = pickBest(hits);
      if (match) {
        return {
          preview: { ...mediaItemToMetaPreview(match), type: 'series', posterShape: 'landscape' },
          cast: match.performers.map((p) => p.name),
          director: match.site?.name ? [match.site.name] : undefined,
          releaseDate: match.date,
          resolvedFrom: 'stash',
          updatedAt: now,
        };
      }
    }
  }

  return { resolvedFrom: 'miss', updatedAt: now };
}

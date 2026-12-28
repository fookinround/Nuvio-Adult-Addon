import { TorBoxClient, type TorBoxCloudItem } from '../debrid/torbox';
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
import { loadVerifiedLibrary, type VerifiedLibrary, type VerifiedSceneRecord } from './library';
import {
  loadVerifiedMovies,
  type VerifiedMovieRecord,
  type VerifiedMoviesLibrary,
} from './moviesLibrary';
import { loadPlayableIndex, type PlayableStreamEntry } from './playableIndex';

const CLOUD_META_CACHE_KEY = 'cloud_meta_cache_v1';
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const ISOLATE_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 600;

const KNOWN_SCENE_STUDIO_REGEX =
  /\b(50plusmilfs?|60plusmilfs?|40somethingmag|maturenl|mature4k|maturexxx|mature|auntjudysxxx|auntjudys|myfriendshotmom|privatesociety|xlgirls|povmasters|grandmams|cum4k|tutor4k|familyscrew|straplez|pornmegaload|scoreland|score|momsbangteens|momsteachsex|naughtyamerica|realitykings|brazzers|vixen|blacked|tushy|deeper|slayed|evilangel|puretaboo|adulttime|laceystarr|olderwomen|olderwomanfun|pureplaymedia|avalon|muchasexo|onlytaboo)\b/i;

const UNWANTED_CLOUD_REGEX =
  /(^|\b)(\[?pornhub\]?.*pack|manyvids|czechvr|virtualrealporn|sexlikereal|badoinkvr|wankzvr|vrbangers|vr180|vr360|180x180|oculus|quest)(\b|$)/i;

const DVD_MOVIE_SIGNAL_REGEX =
  /\b(dvd|dvdr|dvdrip|bdrip|vol\.?\s*\d+|volume\s*\d+|full\s*movie|split[\s._-]*scenes?)\b/i;

export function isUnwantedCloudItem(name?: string): boolean {
  if (!name) return true;
  const decoded = decodeCloudName(name);
  return UNWANTED_CLOUD_REGEX.test(decoded);
}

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
    .replace(
      /\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|HEVC|x264|x265|WEB-?DL|DVDRip|BDRip|REMASTERED|REQ|RQ)\b.*/i,
      ''
    )
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\[$/, '')
    .trim();
  return cleaned || decoded || raw;
}

export interface ParsedCloudRelease {
  decoded: string;
  studio?: string;
  performer?: string;
  date?: string; // YYYY-MM-DD
  cleanQuery: string;
  likelyMovie: boolean;
}

function normalizeDateParts(a: number, b: number, c: number): string | undefined {
  // YYYY MM DD
  if (a >= 1995 && a <= 2035 && b >= 1 && b <= 12 && c >= 1 && c <= 31) {
    return `${a}-${String(b).padStart(2, '0')}-${String(c).padStart(2, '0')}`;
  }
  // DD MM YYYY or MM DD YYYY
  if (c >= 1995 && c <= 2035) {
    if (a >= 1 && a <= 31 && b >= 1 && b <= 12) {
      return `${c}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
    }
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) {
      return `${c}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    }
  }
  // YY MM DD
  if (a >= 0 && a <= 35 && b >= 1 && b <= 12 && c >= 1 && c <= 31) {
    return `${2000 + a}-${String(b).padStart(2, '0')}-${String(c).padStart(2, '0')}`;
  }
  return undefined;
}

export function parseCloudRelease(raw: string): ParsedCloudRelease {
  const decoded = decodeCloudName(raw);
  let date: string | undefined;
  let studio: string | undefined;
  let performer: string | undefined;

  // 1. Extract leading bracketed studio, e.g. "[MatureNL] Lucille L ...", "[50PlusMilfs] Kenzi Foxx ..."
  const bracketStudioMatch = decoded.match(/^\[([A-Za-z0-9][A-Za-z0-9._\-\s]{2,28})\]\s*(.*)$/);
  let body = decoded;
  if (bracketStudioMatch) {
    studio = bracketStudioMatch[1].replace(/[._-]+/g, ' ').trim();
    body = bracketStudioMatch[2].trim();
  }

  // 2. Extract parenthesized dates: "(26 12 12)", "(01 04 2026)", "(24 09 2020)", "(18851 11 13 2014)"
  const parenDate = body.match(
    /\((?:\d{3,6}[.\-\s_]+)?(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2,4})\)/
  );
  if (parenDate) {
    date = normalizeDateParts(
      Number.parseInt(parenDate[1], 10),
      Number.parseInt(parenDate[2], 10),
      Number.parseInt(parenDate[3], 10)
    );
  }

  // 3. Match inline YY.MM.DD / YYYY.MM.DD / DD.MM.YYYY
  if (!date) {
    const ymd = body.match(/(?:^|[.\-\s_(])(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2})(?:$|[.\-\s_)])/);
    if (ymd) {
      date = normalizeDateParts(
        Number.parseInt(ymd[1], 10),
        Number.parseInt(ymd[2], 10),
        Number.parseInt(ymd[3], 10)
      );
      if (!studio) {
        const prefix = body
          .slice(0, ymd.index ?? 0)
          .replace(/[\[\]()]/g, '')
          .replace(/[._-]+/g, ' ')
          .trim();
        if (prefix && prefix.split(/\s+/).length <= 3 && prefix.length >= 3) {
          studio = prefix;
        }
      }
    }
  }

  if (!date) {
    const dmy = body.match(/(?:^|[.\-\s_(])(\d{2})[.\-\s_](\d{2})[.\-\s_](199\d|20\d{2})(?:$|[.\-\s_)])/);
    if (dmy) {
      date = normalizeDateParts(
        Number.parseInt(dmy[1], 10),
        Number.parseInt(dmy[2], 10),
        Number.parseInt(dmy[3], 10)
      );
    }
  }

  // 4. Parse "Studio - Performer - Title" or "Performer - Title"
  const dashParts = body
    .split(/\s+-\s+/)
    .map((p) => p.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean);

  if (dashParts.length >= 2) {
    if (!studio && dashParts[0].split(/\s+/).length <= 3 && dashParts[0].length >= 3) {
      studio = dashParts[0];
      const maybePerf = dashParts[1].split(',')[0].trim();
      if (maybePerf && maybePerf.split(/\s+/).length <= 4 && maybePerf.length >= 3) {
        performer = maybePerf;
      }
    } else if (studio && dashParts[0].split(/\s+/).length <= 4 && dashParts[0].length >= 3) {
      performer = dashParts[0].split(',')[0].trim();
    }
  }

  const withoutDates = body
    .replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b\d{2,4}[.\-\s_]\d{2}[.\-\s_]\d{2,4}\b/g, ' ')
    .replace(
      /\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|AVI|WMV|HEVC|x264|x265|H\.?264|H\.?265|WEB[\s._-]*DL|WEBRip|DVDRip|DVDR|BDRip|XviD|FullHD|REMASTERED|Split[\s._-]*Scenes?|P2P|WRB|KTR|XC|XVX|IEVA|REQ|RQ|XLeech|SPANISH)\b.*/i,
      ' '
    )
    .replace(/\b(199\d|20[0-3]\d)\b/g, ' ')
    .replace(/[._\-]+/g, ' ')
    .replace(/\[/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let cleanQuery = withoutDates;
  if (studio && cleanQuery.toLowerCase().startsWith(studio.toLowerCase())) {
    const stripped = cleanQuery.slice(studio.length).trim();
    if (stripped.length >= 3) cleanQuery = stripped;
  }

  // Prefer focused performer name for "Studio - Performer - long description" filenames
  if (performer && cleanQuery.length > 28) {
    cleanQuery = performer;
  } else {
    cleanQuery = cleanQuery.split(/\s+/).slice(0, 5).join(' ').trim();
  }

  const hasDvdSignal = DVD_MOVIE_SIGNAL_REGEX.test(decoded);
  const hasKnownSceneStudio =
    KNOWN_SCENE_STUDIO_REGEX.test(studio || '') || KNOWN_SCENE_STUDIO_REGEX.test(decoded);
  const likelyMovie = hasDvdSignal || (!date && !hasKnownSceneStudio);

  return { decoded, studio, performer, date, cleanQuery, likelyMovie };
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

export async function resetCloudMetaMisses(kv: KVNamespace | undefined): Promise<number> {
  if (!kv) return 0;
  const cur = await loadCloudMetaCache(kv, { bypassCache: true });
  let cleared = 0;
  const kept: Record<string, CloudMetaCacheEntry> = {};
  for (const [k, v] of Object.entries(cur.entries)) {
    if (v?.resolvedFrom === 'miss') {
      cleared++;
      continue;
    }
    kept[k] = v;
  }
  const next: CloudMetaCacheStore = { entries: kept, updatedAt: Date.now() };
  await kv.put(CLOUD_META_CACHE_KEY, JSON.stringify(next));
  isolateCache = { kv, data: next, loadedAt: Date.now() };
  return cleared;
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

function compactStudio(str?: string): string {
  return (str || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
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
 * 4) Tighter scoreCandidate fallback for undated movies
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
      const sc = scoreCandidate(parsed.decoded, sceneRecordToMediaItem(s));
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
 * Searches BOTH StashDB scenes AND TPDB scenes for studio releases (never misrouting dateless
 * Score/MatureNL/MyFriendsHotMom scenes into Movies!).
 */
export async function resolveCloudItemRemote(
  config: ResolvedConfig,
  item: TorBoxCloudItem
): Promise<CloudMetaCacheEntry> {
  const now = Date.now();
  const parsed = parseCloudRelease(item.name);
  if (parsed.cleanQuery.length < 3 && !parsed.performer) {
    return { resolvedFrom: 'miss', updatedAt: now };
  }

  const stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);

  // 0. Highest-accuracy path: ThePornDB's server-side filename parser (/scenes?parse=...)
  if (tpdb.isConfigured && !parsed.likelyMovie) {
    const rawTrim = parsed.decoded.replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '').replace(/\[$/, '').trim();
    const parseCandidates = [rawTrim];
    const dotted = rawTrim.replace(/\s+/g, '.');
    if (dotted !== rawTrim && !rawTrim.includes(' - ')) {
      parseCandidates.push(dotted);
    }
    for (const pc of parseCandidates) {
      const hit = await tpdb.parseScene(pc);
      if (hit && (hit.poster || hit.background)) {
        return {
          preview: { ...mediaItemToMetaPreview(hit), type: 'series', posterShape: 'landscape' },
          cast: hit.performers.map((p) => p.name),
          director: hit.site?.name ? [hit.site.name] : undefined,
          releaseDate: hit.date,
          resolvedFrom: 'tpdb',
          updatedAt: now,
        };
      }
    }
  }

  // Build focused performer-first query variants (StashDB text search does not index studio names inside titles)
  const queries: string[] = [];
  const pushQ = (q?: string) => {
    const t = (q || '').replace(/\s+/g, ' ').trim();
    if (t.length >= 3 && !queries.includes(t)) queries.push(t);
  };
  if (parsed.performer) pushQ(parsed.performer);
  pushQ(parsed.cleanQuery);
  const first2 = parsed.cleanQuery.split(/\s+/).slice(0, 2).join(' ');
  if (first2.length >= 4) pushQ(first2);
  if (parsed.studio && parsed.performer) pushQ(`${parsed.studio} ${parsed.performer}`);
  if (parsed.studio && parsed.cleanQuery) {
    pushQ(`${parsed.studio} ${parsed.cleanQuery.split(/\s+/).slice(0, 2).join(' ')}`);
  }

  const releaseCompactStudio = compactStudio(parsed.studio);

  const pickBest = (hits: NormalizedMediaItem[]): NormalizedMediaItem | null => {
    let best: NormalizedMediaItem | null = null;
    let bestScore = 0;
    for (const h of hits) {
      if (!h.poster && !h.background) continue;
      let sc = scoreCandidate(parsed.decoded, h);
      // Strong studio + date (±7d) tiebreaker for single-name releases (e.g. "AuntJudysXXX 26 10 27 Molly")
      if (
        sc < getMinMatchScore(h) &&
        h.kind === 'scene' &&
        parsed.date &&
        isDateClose(parsed.date, h.date, 7) &&
        releaseCompactStudio.length >= 4
      ) {
        const hitStudio = compactStudio(h.site?.name);
        if (hitStudio && (hitStudio.includes(releaseCompactStudio) || releaseCompactStudio.includes(hitStudio))) {
          const firstToken = (parsed.performer || parsed.cleanQuery).toLowerCase().split(/\s+/)[0];
          const namesHay = [h.title, ...h.performers.map((p) => p.name)].join(' ').toLowerCase();
          if (firstToken && firstToken.length >= 3 && namesHay.includes(firstToken)) {
            sc = 62;
          }
        }
      }
      if (sc >= getMinMatchScore(h) && sc > bestScore) {
        bestScore = sc;
        best = h;
      }
    }
    return best;
  };

  // Explicit DVD/movie releases try TPDB movies first
  if (parsed.likelyMovie && tpdb.isConfigured) {
    for (const q of queries.slice(0, 2)) {
      const hits = await tpdb.listMovies({ q, perPage: 10 }).catch(() => []);
      const match = pickBest(hits);
      if (match) {
        return {
          preview: { ...mediaItemToMetaPreview(match), type: 'movie', posterShape: 'poster' },
          cast: match.performers.map((p) => p.name),
          director: match.site?.name ? [match.site.name] : undefined,
          releaseDate: match.date,
          resolvedFrom: 'tpdb',
          updatedAt: now,
        };
      }
    }
  }

  // Scene search: StashDB performer-first with perPage=25 (sort by DATE when release date is known)
  if (stash.isConfigured) {
    const sortMode = parsed.date ? 'DATE' : 'TRENDING';
    for (const q of queries.slice(0, 2)) {
      const hits = await stash.listScenes({ q, perPage: 25, sort: sortMode }).catch(() => []);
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

  // Scene search fallback: ThePornDB scenes with perPage=25
  if (tpdb.isConfigured) {
    for (const q of queries.slice(0, 2)) {
      const hits = await tpdb.listScenes({ q, perPage: 25 }).catch(() => []);
      const match = pickBest(hits);
      if (match) {
        return {
          preview: { ...mediaItemToMetaPreview(match), type: 'series', posterShape: 'landscape' },
          cast: match.performers.map((p) => p.name),
          director: match.site?.name ? [match.site.name] : undefined,
          releaseDate: match.date,
          resolvedFrom: 'tpdb',
          updatedAt: now,
        };
      }
    }
  }

  return { resolvedFrom: 'miss', updatedAt: now };
}

export interface CloudBackfillResult {
  totalCloud: number;
  skippedUnwanted: number;
  alreadyResolved: number;
  processed: number;
  newlyMatched: number;
  newlyMissed: number;
  remaining: number;
}

/**
 * Batch backfill for unmatched TorBox Cloud items across all pages (run via admin endpoint or cron).
 */
export async function backfillCloudMetadata(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { limit?: number; reset?: boolean } = {}
): Promise<CloudBackfillResult> {
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  if (!kv || !torbox.isConfigured) {
    return {
      totalCloud: 0,
      skippedUnwanted: 0,
      alreadyResolved: 0,
      processed: 0,
      newlyMatched: 0,
      newlyMissed: 0,
      remaining: 0,
    };
  }

  if (opts.reset) {
    await resetCloudMetaMisses(kv);
  }

  const [cloudItems, sceneLib, moviesLib, playableIdx, metaCache] = await Promise.all([
    torbox.getMyCloudItems().catch(() => []),
    loadVerifiedLibrary(kv),
    loadVerifiedMovies(kv),
    loadPlayableIndex(kv),
    loadCloudMetaCache(kv, { bypassCache: Boolean(opts.reset) }),
  ]);

  const torboxIdMap = new Map<number, string>();
  for (const [mediaId, list] of Object.entries(playableIdx.entries)) {
    for (const e of list) {
      if (e.torboxId) torboxIdMap.set(e.torboxId, mediaId);
    }
  }

  const now = Date.now();
  let skippedUnwanted = 0;
  let alreadyResolved = 0;
  const todo: Array<{ item: TorBoxCloudItem; tbKey: string }> = [];

  for (const item of cloudItems) {
    if (isUnwantedCloudItem(item.name)) {
      skippedUnwanted++;
      continue;
    }
    const tbKey = `tb:${item.protocol}:${item.id}`;
    const local = matchCloudItemLocally(item, sceneLib, moviesLib, playableIdx.entries, torboxIdMap);
    if (local) {
      alreadyResolved++;
      continue;
    }
    const cached = metaCache.entries[tbKey];
    if (cached) {
      const ttl = cached.resolvedFrom === 'miss' ? MISS_TTL_MS : HIT_TTL_MS;
      if (now - cached.updatedAt <= ttl) {
        alreadyResolved++;
        continue;
      }
    }
    todo.push({ item, tbKey });
  }

  const limit = Math.min(25, Math.max(1, opts.limit ?? 15));
  const batch = todo.slice(0, limit);
  const updates: Record<string, CloudMetaCacheEntry> = {};
  let newlyMatched = 0;
  let newlyMissed = 0;

  // Run in gentle chunks of 4 to stay well inside Cloudflare Workers subrequest limits
  for (let i = 0; i < batch.length; i += 4) {
    const chunk = batch.slice(i, i + 4);
    await Promise.all(
      chunk.map(async ({ item, tbKey }) => {
        const res = await resolveCloudItemRemote(config, item);
        updates[tbKey] = res;
        if (res.preview) newlyMatched++;
        else newlyMissed++;
      })
    );
  }

  if (Object.keys(updates).length > 0) {
    await saveCloudMetaCache(kv, updates);
  }

  return {
    totalCloud: cloudItems.length,
    skippedUnwanted,
    alreadyResolved,
    processed: batch.length,
    newlyMatched,
    newlyMissed,
    remaining: Math.max(0, todo.length - batch.length),
  };
}

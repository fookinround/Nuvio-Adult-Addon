import { RealDebridClient } from '../debrid/realdebrid';
import { TorBoxClient } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { searchNewznab } from '../indexers/newznab';
import { buildSearchQueryWaves, MIN_MOVIE_MATCH_SCORE } from '../indexers/queryBuilder';
import {
  searchApibay,
  searchBitsearch,
  searchKnaben,
  searchSolidtorrents,
} from '../indexers/torrents';
import {
  hasBlockedYouthTag,
  isAllowedMediaItem,
  STRICT_MATURE_TAG_REGEX,
  YOUTH_CROSSOVER_BLOCK_REGEX,
} from '../providers/filters';
import {
  buildAddonId,
  frameMoviePosterUrl,
  mediaItemToMetaPreview,
  normalizeMovieTitleKey,
} from '../providers/metadata';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import { HUB_PAGE_SIZE, rotateShuffle } from './library';
import { loadTasteProfile, type TasteProfile } from './profile';

export const SCORE_TPDB_SITE_ID = '232e60de-089f-45e6-a6b2-403cac81e04f';

export const AVALON_TPDB_SITE_UUID = '07de19c6-bb04-47a5-8250-54c289efcdc5';

export const FAVORITE_MOVIE_STUDIOS = [
  { uuid: '232e60de-089f-45e6-a6b2-403cac81e04f', numericId: '6485', name: 'Score', inherentlyMature: false },
  { uuid: '0fd24d62-7643-41d7-84c7-8ff8b90b6286', numericId: '8188', name: 'Lacey Starr Productions', inherentlyMature: true },
  { uuid: '4cc7db05-d56d-441b-80e9-1ebc34ec8821', numericId: '4532', name: 'Older Women', inherentlyMature: true },
  { uuid: '531cfa3c-6974-4058-8b0f-3755840fdcc9', numericId: '7746', name: 'Mature XXX', inherentlyMature: true },
  { uuid: '5c62afb6-a310-4608-81bf-1eebe24d17cc', numericId: '2202', name: 'Porn Mega Load', inherentlyMature: false },
  { uuid: 'a900a8eb-31c2-42af-9aab-244216184eaa', numericId: '6100', name: 'Mature NL', inherentlyMature: true },
  { uuid: 'ff79d852-aa7d-4f6b-bbca-eaca092fa476', numericId: '9094', name: 'Pure Play Media', inherentlyMature: false },
  { uuid: AVALON_TPDB_SITE_UUID, numericId: AVALON_TPDB_SITE_UUID, name: 'Avalon', inherentlyMature: false },
] as const;

const FAVORITE_STUDIO_NAMES = new Set(FAVORITE_MOVIE_STUDIOS.map((s) => s.name.toLowerCase()));
const FAVORITE_STUDIO_IDS = new Set<string>(
  FAVORITE_MOVIE_STUDIOS.flatMap((s) => [s.uuid, s.numericId])
);
const INHERENTLY_MATURE_STUDIO_NAMES = new Set(
  FAVORITE_MOVIE_STUDIOS.filter((s) => s.inherentlyMature).map((s) => s.name.toLowerCase())
);
const INHERENTLY_MATURE_STUDIO_IDS = new Set<string>(
  FAVORITE_MOVIE_STUDIOS.filter((s) => s.inherentlyMature).flatMap((s) => [s.uuid, s.numericId])
);

const MOVIES_LIBRARY_KEY = 'verified_movies_v1';
const CURRENT_MOVIE_MATCH_VERSION = 2;
const MAX_VERIFIED_MOVIES = 1000;
const REJECT_TTL_MS = 5 * 24 * 60 * 60 * 1000;
const MIN_FULL_MOVIE_BYTES = 0.8 * 1024 ** 3; // 0.8 GB floor to exclude single-scene clips
const MAX_DAILY_MOVIE_CACHE = 100;
const STALLED_CACHE_MS = 45 * 60 * 1000;

const NON_MATURE_YOUTH_REGEX = YOUTH_CROSSOVER_BLOCK_REGEX;
const MATURE_SIGNAL_REGEX = STRICT_MATURE_TAG_REGEX;

export function isFavoriteMovieStudio(item: NormalizedMediaItem): boolean {
  const siteId = (item.site?.id || '').toLowerCase();
  const siteName = (item.site?.name || '').toLowerCase();
  return FAVORITE_STUDIO_IDS.has(siteId) || FAVORITE_STUDIO_NAMES.has(siteName);
}

/**
 * Mature + Busty/BBW/Naturals/Voluptuous filter for Full Movies.
 * Strictly rejects any youth/teen/college/crossover titles and requires either an inherently mature studio
 * or explicit Mature/MILF/Granny/Cougar/Busty/BBW/Naturals/Voluptuous tags.
 */
export function isMatureFullMovie(item: NormalizedMediaItem): boolean {
  const haystack = [
    item.title,
    item.description || '',
    item.site?.name || '',
    ...(item.tags || []),
  ].join(' ');

  if (hasBlockedYouthTag(haystack)) return false;

  const siteId = (item.site?.id || '').toLowerCase();
  const siteName = (item.site?.name || '').toLowerCase();
  if (INHERENTLY_MATURE_STUDIO_IDS.has(siteId) || INHERENTLY_MATURE_STUDIO_NAMES.has(siteName)) {
    return true;
  }

  return MATURE_SIGNAL_REGEX.test(haystack);
}

const SINGLE_SCENE_REGEX = /\b(scene\s*\d+|sc\s*\d+|ep\s*\d+|part\s*\d+\s*of|clip\s*\d+|s\d{1,2}e\d{1,2})\b/i;

export function isFullMovieCandidate(hit: IndexerResult): boolean {
  if (hit.matchScore < MIN_MOVIE_MATCH_SCORE) return false;
  if (hit.isCompilation) return false;
  if (SINGLE_SCENE_REGEX.test(hit.title)) return false;
  if (hit.sizeBytes > 0) {
    if (hit.sizeBytes < MIN_FULL_MOVIE_BYTES) return false;
    // Reject short single-scene clips disguised as 4K (<1.5 GB)
    if (hit.resolution === '2160p' && hit.sizeBytes < 1.5 * 1024 ** 3) return false;
  }
  return true;
}

export interface MovieHarvestSource {
  key: string;
  label: string;
  siteId?: string;
  performerId?: string;
  q?: string;
}

const CORE_MATURE_QUERIES = ['mature', 'milf', 'cougar', 'older woman', 'granny', 'housewife'];
const GENERIC_SKIP_TAGS = new Set([
  'hd',
  '4k',
  'straight',
  'hardcore',
  'gonzo',
  'indoors',
  'bedroom',
  'living room',
  'caucasian',
  'white',
  'blonde',
  'brunette',
  'redhead',
  'one on one',
  '1 on 1',
  'blowjob',
  'cumshot',
  'facial',
  'creampie',
  'vaginal',
  'cowgirl',
  'doggy style',
  'missionary',
]);

/**
 * Builds the round-robin source list: all 6 favorite studios + core mature queries +
 * dynamic mature-paired queries from the user's top liked/watched scene tags.
 */
export function buildMovieHarvestSources(profile: TasteProfile): MovieHarvestSource[] {
  const sources: MovieHarvestSource[] = FAVORITE_MOVIE_STUDIOS.map((studio) => ({
    key: `site:${studio.numericId}`,
    label: studio.name,
    siteId: studio.numericId,
  }));

  const seenQueries = new Set<string>();
  const addQuery = (q: string) => {
    const clean = q.trim().toLowerCase();
    if (!clean || seenQueries.has(clean)) return;
    seenQueries.add(clean);
    sources.push({ key: `q:${clean}`, label: `Tag: ${clean}`, q: clean });
  };

  const topSceneTags = Object.entries(profile.tagWeights || {})
    .sort((a, b) => b[1] - a[1])
    .map(([tag]) => tag.trim())
    .filter((tag) => {
      const lower = tag.toLowerCase();
      return (
        tag.length >= 3 &&
        tag.length <= 28 &&
        !GENERIC_SKIP_TAGS.has(lower) &&
        !NON_MATURE_YOUTH_REGEX.test(lower)
      );
    })
    .slice(0, 6);

  for (const tag of topSceneTags) {
    if (MATURE_SIGNAL_REGEX.test(tag)) {
      addQuery(tag);
    } else {
      addQuery(`mature ${tag}`);
    }
  }

  for (const q of CORE_MATURE_QUERIES) {
    addQuery(q);
  }

  return sources;
}

export interface VerifiedMovieRecord {
  id: string;
  preview: MetaPreview;
  date?: string;
  studioName?: string;
  isFavoriteStudio?: boolean;
  tags?: string[];
  streamSource: 'easynews' | 'torbox' | 'rd';
  verifiedAt: number;
  matchVersion?: number;
}

export interface PendingMovieCacheRecord {
  id: string;
  preview: MetaPreview;
  date?: string;
  studioName?: string;
  isFavoriteStudio?: boolean;
  tags?: string[];
  protocol: 'torrent' | 'usenet' | 'rd';
  externalId: string;
  queuedAt: number;
}

export interface VerifiedMoviesLibrary {
  movies: VerifiedMovieRecord[];
  rejectedIds: Record<string, number>;
  pendingCache: PendingMovieCacheRecord[];
  dailyCacheCount: number;
  dailyCacheDate: string;
  nextPage: number;
  sourceIndex: number;
  sourcePages: Record<string, number>;
  updatedAt: number;
}

export function emptyVerifiedMoviesLibrary(): VerifiedMoviesLibrary {
  return {
    movies: [],
    rejectedIds: {},
    pendingCache: [],
    dailyCacheCount: 0,
    dailyCacheDate: '',
    nextPage: 1,
    sourceIndex: 0,
    sourcePages: {},
    updatedAt: 0,
  };
}

/**
 * Normalizes a movie preview so older KV entries get framed 2:3 vertical DVD box covers.
 */
function normalizeStoredMoviePreview(preview: MetaPreview): MetaPreview {
  return {
    ...preview,
    type: 'movie',
    posterShape: 'poster',
    poster: preview.poster ? frameMoviePosterUrl(preview.poster) : undefined,
  };
}

/**
 * Deduplicates VerifiedMovieRecords by normalized title, keeping the newest release date.
 */
export function dedupeMovieRecords(records: VerifiedMovieRecord[]): VerifiedMovieRecord[] {
  const byTitle = new Map<string, VerifiedMovieRecord>();
  for (const rec of records) {
    if (!rec.preview.poster) continue;
    const key = normalizeMovieTitleKey(rec.preview.name) || rec.id;
    const existing = byTitle.get(key);
    if (!existing) {
      byTitle.set(key, rec);
      continue;
    }
    const existingDate = existing.date || '';
    const nextDate = rec.date || '';
    if (nextDate > existingDate) {
      byTitle.set(key, rec);
    }
  }
  return Array.from(byTitle.values());
}

export async function loadVerifiedMovies(kv?: KVNamespace): Promise<VerifiedMoviesLibrary> {
  if (!kv) return emptyVerifiedMoviesLibrary();
  try {
    const raw = (await kv.get(MOVIES_LIBRARY_KEY, 'json')) as Partial<VerifiedMoviesLibrary> | null;
    if (!raw || typeof raw !== 'object') return emptyVerifiedMoviesLibrary();
    const movies = Array.isArray(raw.movies)
      ? raw.movies
          .filter((m) => Boolean(m?.preview?.poster))
          .map((m) => ({
            ...m,
            preview: normalizeStoredMoviePreview(m.preview),
          }))
      : [];
    return {
      movies: dedupeMovieRecords(movies),
      rejectedIds: raw.rejectedIds && typeof raw.rejectedIds === 'object' ? raw.rejectedIds : {},
      pendingCache: Array.isArray(raw.pendingCache) ? raw.pendingCache : [],
      dailyCacheCount: typeof raw.dailyCacheCount === 'number' ? raw.dailyCacheCount : 0,
      dailyCacheDate: typeof raw.dailyCacheDate === 'string' ? raw.dailyCacheDate : '',
      nextPage: typeof raw.nextPage === 'number' && raw.nextPage >= 1 ? raw.nextPage : 1,
      sourceIndex: typeof raw.sourceIndex === 'number' && raw.sourceIndex >= 0 ? raw.sourceIndex : 0,
      sourcePages: raw.sourcePages && typeof raw.sourcePages === 'object' ? raw.sourcePages : {},
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    };
  } catch {
    return emptyVerifiedMoviesLibrary();
  }
}

export async function saveVerifiedMovies(
  kv: KVNamespace | undefined,
  lib: VerifiedMoviesLibrary
): Promise<void> {
  if (!kv) return;
  try {
    lib.movies = dedupeMovieRecords(lib.movies).slice(0, MAX_VERIFIED_MOVIES);
    lib.updatedAt = Date.now();
    await kv.put(MOVIES_LIBRARY_KEY, JSON.stringify(lib));
  } catch {
    // Non-fatal
  }
}

export function isTorboxOrEasynewsMovie(m: VerifiedMovieRecord): boolean {
  if (m.streamSource !== 'torbox' && m.streamSource !== 'easynews') return false;
  const hay = [m.preview.name, m.preview.description || '', m.studioName || '', ...(m.tags || []), ...(m.preview.genres || [])].join(' ');
  return !hasBlockedYouthTag(hay);
}

/** Row 1: Endless Full Movies (30-second rotating shuffle across all TorBox/Easynews-verified mature Full Movies). */
export function selectVerifiedMovies(
  lib: VerifiedMoviesLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const pool = lib.movies.filter(isTorboxOrEasynewsMovie);
  if (pool.length === 0) return [];
  const shuffled = rotateShuffle(pool, 30_000, 109);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((m) => m.preview);
}

/** Row 2: Latest from My 7 Studios (newest release date first, TorBox/Easynews-verified only). */
export function selectLatestStudioMovies(
  lib: VerifiedMoviesLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const eligible = lib.movies.filter(isTorboxOrEasynewsMovie);
  if (eligible.length === 0) return [];
  const fromFavStudios = eligible.filter((m) => {
    if (m.isFavoriteStudio) return true;
    const studioLower = (m.studioName || '').toLowerCase();
    if (studioLower && FAVORITE_STUDIO_NAMES.has(studioLower)) return true;
    const descLower = (m.preview.description || '').toLowerCase();
    return Array.from(FAVORITE_STUDIO_NAMES).some((name) => descLower.includes(name));
  });
  const pool = fromFavStudios.length > 0 ? fromFavStudios : eligible;
  const sorted = [...pool].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const start = (page - 1) * pageSize;
  return sorted.slice(start, start + pageSize).map((m) => m.preview);
}

/** Row 3: Tag-Matched Movies (boosts TorBox/Easynews-verified mature movies that overlap with watched scene tags). */
export function selectTagMatchedMovies(
  lib: VerifiedMoviesLibrary,
  profile: TasteProfile,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const eligible = lib.movies.filter(isTorboxOrEasynewsMovie);
  if (eligible.length === 0) return [];
  const tagWeights = new Map<string, number>(
    Object.entries(profile.tagWeights || {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const scored = eligible.map((m, idx) => {
    const tags = [...(m.tags || []), ...(m.preview.genres || [])];
    let score = 0;
    for (const t of tags) {
      const w = tagWeights.get(t.toLowerCase());
      if (w) score += w * 3;
    }
    const text = `${m.preview.name} ${m.preview.description || ''}`.toLowerCase();
    for (const [tagKey, weight] of tagWeights.entries()) {
      if (tagKey.length >= 4 && text.includes(tagKey)) {
        score += weight;
      }
    }
    // Slight deterministic jitter per 30s window among equal-score items
    const tie = ((idx * 31 + Math.floor(Date.now() / 30_000)) % 7) * 0.01;
    return { m, score: score + tie };
  });
  scored.sort((a, b) => b.score - a.score);
  const start = (page - 1) * pageSize;
  return scored.slice(start, start + pageSize).map((s) => s.m.preview);
}

/** Row 4: Throwback Movies (2008–2018 mature classics, TorBox/Easynews-verified only, rotating shuffle). */
export function selectThrowbackMovies(
  lib: VerifiedMoviesLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const classics = lib.movies.filter((m) => {
    if (!isTorboxOrEasynewsMovie(m)) return false;
    const year = m.date ? Number.parseInt(m.date.slice(0, 4), 10) : 0;
    return year >= 2008 && year <= 2018;
  });
  if (classics.length === 0) return [];
  const shuffled = rotateShuffle(classics, 30_000, 211);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((m) => m.preview);
}

/** Discover → Movies genre & studio filter over TorBox/Easynews-verified KV movies. */
export function selectMoviesByGenre(
  lib: VerifiedMoviesLibrary,
  genre: string,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const g = genre.trim().toLowerCase();
  if (!g) return selectVerifiedMovies(lib, page, pageSize);

  const isStudioFilter = g.startsWith('studio:');
  const needle = isStudioFilter ? g.replace(/^studio:\s*/, '').trim() : g;

  const matched = lib.movies.filter((m) => {
    if (!isTorboxOrEasynewsMovie(m)) return false;
    if (isStudioFilter) {
      const studio = (m.studioName || '').toLowerCase();
      const desc = (m.preview.description || '').toLowerCase();
      return studio.includes(needle) || desc.includes(needle);
    }
    const hay = [
      m.preview.name,
      m.preview.description || '',
      ...(m.tags || []),
      ...(m.preview.genres || []),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(needle);
  });

  const shuffled = rotateShuffle(matched, 30_000, 307);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((m) => m.preview);
}

export interface MovieHarvestResult {
  added: number;
  rejected: number;
  probed: number;
  promoted: number;
  queuedForCache: number;
  totalVerified: number;
  nextPage: number;
  sourcesChecked?: string[];
  rawFetched?: number;
  error?: string;
}

/**
 * Background harvester for Full DVD Movies (6 favorite mature studios + tag-matched similar
 * mature movies on ThePornDB -> verified instant-playable on Easynews LAX / TorBox,
 * plus quiet up-to-10/day TorBox auto-caching for uncached favorite-studio movies).
 */
export async function runMovieHarvest(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxProbes?: number; siteId?: string; resetRejected?: boolean } = {}
): Promise<MovieHarvestResult> {
  const maxProbes = opts.maxProbes ?? 12;
  const [lib, profile] = await Promise.all([loadVerifiedMovies(kv), loadTasteProfile(kv)]);

  if (opts.resetRejected) {
    lib.rejectedIds = {};
    lib.sourcePages = {};
    lib.sourceIndex = 0;
  }

  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(config.enableTorrents && torbox.isConfigured);
  const realDebrid = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
  const useRd = Boolean(config.enableTorrents && realDebrid.isConfigured);

  if (!kv || !tpdb.isConfigured || (!useEasynews && !useTorbox && !useRd)) {
    return {
      added: 0,
      rejected: 0,
      probed: 0,
      promoted: 0,
      queuedForCache: 0,
      totalVerified: lib.movies.length,
      nextPage: lib.nextPage,
      error: !tpdb.isConfigured ? 'tpdb_unconfigured' : 'missing_kv_or_providers',
    };
  }

  const now = Date.now();
  const todayStr = new Date(now).toISOString().slice(0, 10);
  if (lib.dailyCacheDate !== todayStr) {
    lib.dailyCacheDate = todayStr;
    lib.dailyCacheCount = 0;
  }

  const cleanRejected: Record<string, number> = {};
  for (const [id, ts] of Object.entries(lib.rejectedIds)) {
    if (now - ts < REJECT_TTL_MS) cleanRejected[id] = ts;
  }
  lib.rejectedIds = cleanRejected;

  // Step 0: Promote completed pending auto-cached Full Movies from TorBox & Real-Debrid into verified KV
  let promoted = 0;
  const newlyVerified: VerifiedMovieRecord[] = [];
  if ((useTorbox || useRd) && lib.pendingCache.length > 0) {
    const [usenetList, torrentList] = useTorbox
      ? await Promise.all([
          torbox.getUsenetList(true).catch(() => []),
          torbox.getTorrentList(true).catch(() => []),
        ])
      : [[], []];
    const usenetById = new Map(usenetList.map((u) => [String(u.id), u]));
    const torrentById = new Map(torrentList.map((t) => [String(t.id), t]));
    const stillPending: PendingMovieCacheRecord[] = [];

    for (const p of lib.pendingCache) {
      if (p.protocol === 'rd') {
        if (!useRd) continue;
        const info = await realDebrid.getTorrentInfo(p.externalId).catch(() => null);
        if (info?.status === 'downloaded') {
          newlyVerified.push({
            id: p.id,
            preview: normalizeStoredMoviePreview(p.preview),
            date: p.date,
            studioName: p.studioName,
            isFavoriteStudio: p.isFavoriteStudio,
            tags: p.tags,
            streamSource: 'rd',
            verifiedAt: now,
          matchVersion: CURRENT_MOVIE_MATCH_VERSION,
          });
          promoted++;
        } else if (
          !info ||
          ['error', 'dead', 'virus', 'magnet_error'].includes(info.status) ||
          now - p.queuedAt >= STALLED_CACHE_MS
        ) {
          await realDebrid.deleteTorrent(p.externalId).catch(() => undefined);
          lib.rejectedIds[p.id] = now;
        } else {
          stillPending.push(p);
        }
        continue;
      }

      const item =
        p.protocol === 'usenet' ? usenetById.get(p.externalId) : torrentById.get(p.externalId);
      const isReady = Boolean(
        item && (item.download_finished || item.cached || (item.progress ?? 0) >= 1)
      );
      if (isReady) {
        newlyVerified.push({
          id: p.id,
          preview: normalizeStoredMoviePreview(p.preview),
          date: p.date,
          studioName: p.studioName,
          isFavoriteStudio: p.isFavoriteStudio,
          tags: p.tags,
          streamSource: 'torbox',
          verifiedAt: now,
          matchVersion: CURRENT_MOVIE_MATCH_VERSION,
        });
        promoted++;
      } else if (now - p.queuedAt < STALLED_CACHE_MS) {
        stillPending.push(p);
      } else {
        lib.rejectedIds[p.id] = now;
      }
    }
    lib.pendingCache = stillPending;
  }

  let sources: MovieHarvestSource[] = opts.siteId
    ? [{ key: `site:${opts.siteId}`, label: opts.siteId, siteId: opts.siteId }]
    : buildMovieHarvestSources(profile);

  // Live-sync any newly liked studios & performers from ThePornDB /favourites
  if (!opts.siteId) {
    const liveFavs = await tpdb.getFavourites().catch(() => ({ sites: [], performers: [], scenes: [], movies: [] }));
    const existingSourceKeys = new Set(sources.map((s) => s.key));
    const extraSources: MovieHarvestSource[] = [];
    for (const siteId of liveFavs.sites) {
      const key = `site:${siteId}`;
      if (!existingSourceKeys.has(key)) {
        existingSourceKeys.add(key);
        extraSources.push({ key, label: `TPDB Fav Site ${siteId}`, siteId });
      }
    }
    if (liveFavs.performers.length > 0) {
      const perfIdx = Math.floor(now / (5 * 60_000)) % liveFavs.performers.length;
      const pickedPerfs = Array.from(
        new Set([
          liveFavs.performers[perfIdx],
          liveFavs.performers[(perfIdx + 1) % liveFavs.performers.length],
        ])
      );
      for (const pid of pickedPerfs) {
        const key = `perf:${pid}`;
        if (!existingSourceKeys.has(key)) {
          existingSourceKeys.add(key);
          extraSources.push({ key, label: `TPDB Fav Performer ${pid}`, performerId: pid });
        }
      }
    }
    if (extraSources.length > 0) {
      // Place newly liked TPDB studios & rotating favorite performers right at the front alongside the 7 core studios
      sources = [...extraSources, ...sources];
    }
  }

  const existingIds = new Set([
    ...lib.movies.map((m) => m.id),
    ...lib.pendingCache.map((p) => p.id),
    ...newlyVerified.map((m) => m.id),
  ]);
  const existingTitles = new Set(
    lib.movies.map((m) => normalizeMovieTitleKey(m.preview.name)).filter(Boolean)
  );

  const toProbe: Array<{ item: NormalizedMediaItem; addonId: string; queries: string[] }> = [];
  let sourceIdx = lib.sourceIndex % Math.max(1, sources.length);
  let rawFetched = 0;
  let lastError: string | undefined;
  const sourcesChecked: string[] = [];

  const maxHops = Math.min(4, sources.length);
  const perSourceCap = Math.max(3, Math.ceil(maxProbes / 2));

  for (let hop = 0; hop < maxHops && toProbe.length < maxProbes; hop++) {
    const src = sources[sourceIdx];
    const currentPage = lib.sourcePages[src.key] ?? 1;
    sourcesChecked.push(`${src.label} (p${currentPage})`);

    let rawPage: NormalizedMediaItem[] = [];
    try {
      rawPage = await tpdb.listMovies({
        page: currentPage,
        perPage: 25,
        siteId: src.siteId,
        performerId: src.performerId,
        q: src.q,
      });
      rawFetched += rawPage.length;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      sourceIdx = (sourceIdx + 1) % sources.length;
      continue;
    }

    const reachedEnd = rawPage.length < 25;
    let pickedFromSource = 0;
    for (const item of rawPage) {
      if (toProbe.length >= maxProbes || pickedFromSource >= perSourceCap) break;
      // Strict cover poster requirement: skip movies without a real poster image
      if (!item.poster || !/^https?:\/\//i.test(item.poster)) continue;
      const isAvalon =
        src.siteId === AVALON_TPDB_SITE_UUID || (item.site?.name || '').toLowerCase() === 'avalon';
      if (!isAllowedMediaItem(item, config.contentFilter, { minYear: isAvalon ? 0 : 2008 })) continue;
      if (!isMatureFullMovie(item)) continue;

      const addonId = buildAddonId(item.source, item.kind, item.id);
      const titleKey = normalizeMovieTitleKey(item.title);
      if (existingIds.has(addonId) || lib.rejectedIds[addonId]) continue;
      if (titleKey && existingTitles.has(titleKey)) continue;

      const { wave1, wave2 } = buildSearchQueryWaves(item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length === 0) continue;

      existingIds.add(addonId);
      if (titleKey) existingTitles.add(titleKey);
      toProbe.push({ item, addonId, queries });
      pickedFromSource++;
    }

    lib.sourcePages[src.key] = reachedEnd || currentPage >= 10 ? 1 : currentPage + 1;
    sourceIdx = (sourceIdx + 1) % sources.length;
  }

  lib.sourceIndex = sourceIdx;
  const page = lib.nextPage;

  let added = 0;
  let rejected = 0;
  let queuedForCache = 0;
  const easynewsMisses: typeof toProbe = [];

  if (useEasynews && toProbe.length > 0) {
    const BATCH_SIZE = 5;
    const TIMEOUT_MS = 4500;
    for (let i = 0; i < toProbe.length; i += BATCH_SIZE) {
      const batch = toProbe.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (entry) => {
          let timedOut = false;
          for (const q of entry.queries) {
            const t0 = Date.now();
            const hits = await searchEasynews({
              username: config.easynewsUsername,
              password: config.easynewsPassword,
              query: q,
              mediaItem: entry.item,
              timeoutMs: TIMEOUT_MS,
            }).catch(() => {
              timedOut = true;
              return [];
            });
            if (hits.some(isFullMovieCandidate)) {
              return { entry, ok: true, timedOut: false };
            }
            if (Date.now() - t0 >= TIMEOUT_MS - 150) {
              timedOut = true;
              break;
            }
          }
          return { entry, ok: false, timedOut };
        })
      );

      for (const { entry, ok, timedOut } of results) {
        if (ok) {
          newlyVerified.push({
            id: entry.addonId,
            preview: mediaItemToMetaPreview(entry.item),
            date: entry.item.date,
            studioName: entry.item.site?.name,
            isFavoriteStudio: isFavoriteMovieStudio(entry.item),
            tags: entry.item.tags,
            streamSource: 'easynews',
            verifiedAt: now,
          matchVersion: CURRENT_MOVIE_MATCH_VERSION,
          });
          added++;
        } else if (!timedOut) {
          easynewsMisses.push(entry);
        }
      }
    }
  } else {
    easynewsMisses.push(...toProbe);
  }

  // Wave B: Search Knaben + TPB + SolidTorrents + BitSearch + NZBFinder + Treasure Maps,
  // batch-check TorBox Torrent & Usenet caches, and probe Real-Debrid for instant hits + favorite-studio auto-caching
  if ((useTorbox || useRd) && easynewsMisses.length > 0) {
    const newznabIndexers: Array<{ name: string; baseUrl: string; apiKey: string }> = [];
    if (config.nzbfinderApiKey) {
      newznabIndexers.push({ name: 'NZBFinder', baseUrl: config.nzbfinderUrl, apiKey: config.nzbfinderApiKey });
    }
    if (config.treasuremapsApiKey) {
      newznabIndexers.push({ name: 'TreasureMaps', baseUrl: config.treasuremapsUrl, apiKey: config.treasuremapsApiKey });
    }

    const candidateLists: Array<{
      entry: (typeof easynewsMisses)[number];
      validTorrents: IndexerResult[];
      validTorrentHashes: string[];
      validNzbs: IndexerResult[];
      validUsenetHashes: string[];
    }> = [];

    const INDEXER_BATCH = 5;
    for (let i = 0; i < easynewsMisses.length; i += INDEXER_BATCH) {
      const batch = easynewsMisses.slice(i, i + INDEXER_BATCH);
      const batchRes = await Promise.all(
        batch.map(async (entry) => {
          const runQuery = async (q: string) => {
            const [knaben, apibay, solid, bitsearch, ...nzbLists] = await Promise.all([
              searchKnaben(q, entry.item).catch(() => []),
              searchApibay(q, entry.item).catch(() => []),
              searchSolidtorrents(q, entry.item).catch(() => []),
              searchBitsearch(q, entry.item).catch(() => []),
              ...newznabIndexers.map((idx) => searchNewznab(idx, q, entry.item).catch(() => [])),
            ]);
            return {
              torrents: [...knaben, ...apibay, ...solid, ...bitsearch],
              nzbs: nzbLists.flat(),
            };
          };

          let primary = await runQuery(entry.queries[0]);
          const seenHash = new Set<string>();
          const validTorrents: IndexerResult[] = [];
          const collectTorrents = (list: IndexerResult[]) => {
            for (const h of list) {
              if (!h.infoHash || !isFullMovieCandidate(h)) continue;
              const hash = h.infoHash.toLowerCase();
              if (seenHash.has(hash)) continue;
              seenHash.add(hash);
              validTorrents.push(h);
            }
          };
          collectTorrents(primary.torrents);
          let validNzbs = primary.nzbs.filter((h) => isFullMovieCandidate(h) && Boolean(h.downloadUrl));

          // Fallback to 2nd query variant (e.g. zero-padded volume or studio+title) if 1st query had 0 hits
          if (validTorrents.length === 0 && validNzbs.length === 0 && entry.queries[1]) {
            const fallback = await runQuery(entry.queries[1]);
            collectTorrents(fallback.torrents);
            validNzbs = fallback.nzbs.filter((h) => isFullMovieCandidate(h) && Boolean(h.downloadUrl));
          }

          validTorrents.sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0) || b.matchScore - a.matchScore);
          validNzbs.sort((a, b) => b.matchScore - a.matchScore);
          const validTorrentHashes = validTorrents.map((h) => h.infoHash!.toLowerCase());
          const validUsenetHashes = validNzbs
            .map((h) => h.cacheHash?.toLowerCase())
            .filter((h): h is string => Boolean(h));

          return { entry, validTorrents, validTorrentHashes, validNzbs, validUsenetHashes };
        })
      );
      candidateLists.push(...batchRes);
    }

    const allTorrentHashes = Array.from(new Set(candidateLists.flatMap((t) => t.validTorrentHashes)));
    const allUsenetHashes = Array.from(new Set(candidateLists.flatMap((t) => t.validUsenetHashes)));
    const [cachedTorrentHashes, cachedUsenetHashes] = useTorbox
      ? await Promise.all([
          allTorrentHashes.length > 0
            ? torbox.checkTorrentCached(allTorrentHashes).catch(() => new Set<string>())
            : Promise.resolve(new Set<string>()),
          allUsenetHashes.length > 0
            ? torbox.checkUsenetCached(allUsenetHashes).catch(() => new Set<string>())
            : Promise.resolve(new Set<string>()),
        ])
      : [new Set<string>(), new Set<string>()];

    let rdProbesThisRun = 0;
    const MAX_RD_PROBES_PER_RUN = 8;

    for (const { entry, validTorrents, validTorrentHashes, validNzbs, validUsenetHashes } of candidateLists) {
      const hasCachedTorbox =
        useTorbox &&
        (validTorrentHashes.some((h) => cachedTorrentHashes.has(h)) ||
          validUsenetHashes.some((h) => cachedUsenetHashes.has(h)));

      if (hasCachedTorbox) {
        newlyVerified.push({
          id: entry.addonId,
          preview: mediaItemToMetaPreview(entry.item),
          date: entry.item.date,
          studioName: entry.item.site?.name,
          isFavoriteStudio: isFavoriteMovieStudio(entry.item),
          tags: entry.item.tags,
          streamSource: 'torbox',
          verifiedAt: now,
          matchVersion: CURRENT_MOVIE_MATCH_VERSION,
        });
        added++;
        continue;
      }

      // Real-Debrid instant-cache check (if RD already has it cached, status='downloaded' immediately!)
      const bestTorrent =
        validTorrents.find((h) => h.magnetUrl && (h.seeders ?? 0) >= 1) ??
        validTorrents.find((h) => h.magnetUrl);
      if (useRd && bestTorrent?.magnetUrl && rdProbesThisRun < MAX_RD_PROBES_PER_RUN) {
        rdProbesThisRun++;
        try {
          const rdId = await realDebrid.addMagnet(bestTorrent.magnetUrl);
          await realDebrid.selectFiles(rdId, 'all').catch(() => undefined);
          const info = await realDebrid.getTorrentInfo(rdId).catch(() => null);
          if (info?.status === 'downloaded') {
            newlyVerified.push({
              id: entry.addonId,
              preview: mediaItemToMetaPreview(entry.item),
              date: entry.item.date,
              studioName: entry.item.site?.name,
              isFavoriteStudio: isFavoriteMovieStudio(entry.item),
              tags: entry.item.tags,
              streamSource: 'rd',
              verifiedAt: now,
          matchVersion: CURRENT_MOVIE_MATCH_VERSION,
            });
            added++;
            continue;
          }
          // Not instantly cached on RD: keep queued only for favorite studios within daily cap, else delete to keep RD clean
          if (
            isFavoriteMovieStudio(entry.item) &&
            (bestTorrent.seeders ?? 0) >= 1 &&
            lib.dailyCacheCount < MAX_DAILY_MOVIE_CACHE &&
            queuedForCache < 3 &&
            info &&
            !['error', 'dead', 'virus', 'magnet_error'].includes(info.status)
          ) {
            lib.pendingCache.push({
              id: entry.addonId,
              preview: mediaItemToMetaPreview(entry.item),
              date: entry.item.date,
              studioName: entry.item.site?.name,
              isFavoriteStudio: true,
              tags: entry.item.tags,
              protocol: 'rd',
              externalId: rdId,
              queuedAt: now,
            });
            lib.dailyCacheCount++;
            queuedForCache++;
            continue;
          }
          await realDebrid.deleteTorrent(rdId).catch(() => undefined);
        } catch {
          // Fall through to TorBox auto-cache
        }
      }

      if (
        useTorbox &&
        isFavoriteMovieStudio(entry.item) &&
        lib.dailyCacheCount < MAX_DAILY_MOVIE_CACHE &&
        queuedForCache < 3
      ) {
        // Quietly auto-cache rare uncached favorite-studio movie into TorBox (Usenet NZB first since it's fast, then seeded torrent)
        let queued = false;
        const bestNzb = validNzbs[0];
        if (bestNzb?.downloadUrl) {
          const torboxId = await torbox
            .createUsenetDownload(bestNzb.downloadUrl, bestNzb.title)
            .catch(() => 0);
          if (torboxId) {
            lib.pendingCache.push({
              id: entry.addonId,
              preview: mediaItemToMetaPreview(entry.item),
              date: entry.item.date,
              studioName: entry.item.site?.name,
              isFavoriteStudio: true,
              tags: entry.item.tags,
              protocol: 'usenet',
              externalId: String(torboxId),
              queuedAt: now,
            });
            lib.dailyCacheCount++;
            queuedForCache++;
            queued = true;
          }
        }
        if (!queued && bestTorrent?.magnetUrl && (bestTorrent.seeders ?? 0) >= 1) {
          const torboxId = await torbox
            .createTorrent(bestTorrent.magnetUrl)
            .catch(() => 0);
          if (torboxId) {
            lib.pendingCache.push({
              id: entry.addonId,
              preview: mediaItemToMetaPreview(entry.item),
              date: entry.item.date,
              studioName: entry.item.site?.name,
              isFavoriteStudio: true,
              tags: entry.item.tags,
              protocol: 'torrent',
              externalId: String(torboxId),
              queuedAt: now,
            });
            lib.dailyCacheCount++;
            queuedForCache++;
            queued = true;
          }
        }
        if (!queued) {
          lib.rejectedIds[entry.addonId] = now;
          rejected++;
        }
      } else {
        lib.rejectedIds[entry.addonId] = now;
        rejected++;
      }
    }
  } else {
    for (const entry of easynewsMisses) {
      lib.rejectedIds[entry.addonId] = now;
      rejected++;
    }
  }

  lib.movies = dedupeMovieRecords([...newlyVerified, ...lib.movies]).slice(0, MAX_VERIFIED_MOVIES);
  lib.nextPage = page;
  await saveVerifiedMovies(kv, lib);

  return {
    added,
    rejected,
    probed: toProbe.length,
    promoted,
    queuedForCache,
    totalVerified: lib.movies.length,
    nextPage: page,
    sourcesChecked,
    rawFetched,
    ...(lastError ? { error: lastError } : {}),
  };
}

export async function evictDeadMovieFromKv(
  kv: KVNamespace | undefined,
  movieId: string
): Promise<void> {
  if (!kv || !movieId) return;
  try {
    const lib = await loadVerifiedMovies(kv);
    const before = lib.movies.length;
    const next = lib.movies.filter((m) => m.id !== movieId);
    if (next.length === before) return;
    lib.movies = next;
    lib.rejectedIds[movieId] = Date.now();
    await saveVerifiedMovies(kv, lib);
  } catch {
    // Non-fatal
  }
}

export interface MovieRevalidateResult {
  checked: number;
  kept: number;
  evicted: number;
  remainingLegacy: number;
  totalVerified: number;
}

/**
 * Re-verifies legacy KV movies (matchVersion !== 2) under strict matching rules in gentle chunks of 2.
 * Keeps valid movies (stamping matchVersion = 2) and only evicts clean non-error misses.
 */
export async function revalidateLegacyMovies(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  maxChecks = 4
): Promise<MovieRevalidateResult> {
  const lib = await loadVerifiedMovies(kv);
  const legacy = lib.movies.filter((m) => m.matchVersion !== CURRENT_MOVIE_MATCH_VERSION);
  if (!kv || legacy.length === 0) {
    return {
      checked: 0,
      kept: 0,
      evicted: 0,
      remainingLegacy: legacy.length,
      totalVerified: lib.movies.length,
    };
  }

  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  if (!tpdb.isConfigured) {
    return {
      checked: 0,
      kept: 0,
      evicted: 0,
      remainingLegacy: legacy.length,
      totalVerified: lib.movies.length,
    };
  }

  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(config.enableTorrents && torbox.isConfigured);

  const newznabIndexers: Array<{ name: string; baseUrl: string; apiKey: string }> = [];
  if (config.nzbfinderApiKey) {
    newznabIndexers.push({ name: 'NZBFinder', baseUrl: config.nzbfinderUrl, apiKey: config.nzbfinderApiKey });
  }
  if (config.treasuremapsApiKey) {
    newznabIndexers.push({ name: 'TreasureMaps', baseUrl: config.treasuremapsUrl, apiKey: config.treasuremapsApiKey });
  }

  const batch = legacy.slice(0, maxChecks);
  const now = Date.now();
  const keptIds = new Map<string, 'easynews' | 'torbox'>();
  const evictedIds = new Set<string>();

  for (let i = 0; i < batch.length; i += 2) {
    const chunk = batch.slice(i, i + 2);
    await Promise.all(
      chunk.map(async (rec) => {
        const rawId = rec.id.split(':').slice(2).join(':');
        if (!rawId) return;
        const item = await tpdb.getMovie(rawId).catch(() => null);
        if (!item) return; // Upstream failure: skip instead of evicting
        const { wave1, wave2 } = buildSearchQueryWaves(item);
        const queries = [...wave1, ...wave2].slice(0, 2);
        if (queries.length === 0) return;

        let hadError = false;
        if (useEasynews) {
          for (const q of queries) {
            const t0 = Date.now();
            const hits = await searchEasynews({
              username: config.easynewsUsername,
              password: config.easynewsPassword,
              query: q,
              mediaItem: item,
              timeoutMs: 4200,
            }).catch(() => {
              hadError = true;
              return [];
            });
            if (hits.some(isFullMovieCandidate)) {
              keptIds.set(rec.id, 'easynews');
              return;
            }
            if (Date.now() - t0 >= 4000) {
              hadError = true;
              break;
            }
          }
        }

        if (useTorbox) {
          const batchRes = await Promise.all(
            queries.flatMap((q) => [
              searchKnaben(q, item, 4000).catch(() => {
                hadError = true;
                return [];
              }),
              searchApibay(q, item, 4000).catch(() => {
                hadError = true;
                return [];
              }),
              ...newznabIndexers.map((idx) =>
                searchNewznab(idx, q, item).catch(() => {
                  hadError = true;
                  return [];
                })
              ),
            ])
          );
          const allHits = batchRes.flat();
          const tHashes = Array.from(
            new Set(
              allHits
                .filter((h) => h.protocol === 'torrent' && isFullMovieCandidate(h) && Boolean(h.infoHash))
                .map((h) => h.infoHash!.toLowerCase())
            )
          );
          const uHashes = Array.from(
            new Set(
              allHits
                .filter((h) => h.protocol === 'usenet' && isFullMovieCandidate(h) && Boolean(h.cacheHash))
                .map((h) => h.cacheHash!.toLowerCase())
            )
          );
          if (tHashes.length > 0 || uHashes.length > 0) {
            const [cT, cU] = await Promise.all([
              tHashes.length > 0
                ? torbox.checkTorrentCached(tHashes).catch(() => {
                    hadError = true;
                    return new Set<string>();
                  })
                : Promise.resolve(new Set<string>()),
              uHashes.length > 0
                ? torbox.checkUsenetCached(uHashes).catch(() => {
                    hadError = true;
                    return new Set<string>();
                  })
                : Promise.resolve(new Set<string>()),
            ]);
            if (tHashes.some((h) => cT.has(h)) || uHashes.some((h) => cU.has(h))) {
              keptIds.set(rec.id, 'torbox');
              return;
            }
          }
        }

        if (!hadError) {
          evictedIds.add(rec.id);
        }
      })
    );
  }

  let kept = 0;
  let evicted = 0;
  const nextMovies: VerifiedMovieRecord[] = [];
  for (const m of lib.movies) {
    if (keptIds.has(m.id)) {
      kept++;
      nextMovies.push({
        ...m,
        streamSource: keptIds.get(m.id)!,
        matchVersion: CURRENT_MOVIE_MATCH_VERSION,
        verifiedAt: now,
      });
    } else if (evictedIds.has(m.id)) {
      evicted++;
      lib.rejectedIds[m.id] = now;
    } else {
      nextMovies.push(m);
    }
  }

  lib.movies = nextMovies;
  if (kept > 0 || evicted > 0) {
    await saveVerifiedMovies(kv, lib);
  }

  const remainingLegacy = lib.movies.filter((m) => m.matchVersion !== CURRENT_MOVIE_MATCH_VERSION).length;
  return {
    checked: batch.length,
    kept,
    evicted,
    remainingLegacy,
    totalVerified: lib.movies.length,
  };
}

import { TorBoxClient } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { buildSearchQueryWaves } from '../indexers/queryBuilder';
import { searchKnaben } from '../indexers/torrents';
import { isAllowedMediaItem } from '../providers/filters';
import { buildAddonId, mediaItemToMetaPreview } from '../providers/metadata';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import { HUB_PAGE_SIZE, rotateShuffle } from './library';
import { loadTasteProfile, type TasteProfile } from './profile';

export const SCORE_TPDB_SITE_ID = '232e60de-089f-45e6-a6b2-403cac81e04f';

export const FAVORITE_MOVIE_STUDIOS = [
  { uuid: '232e60de-089f-45e6-a6b2-403cac81e04f', numericId: '6485', name: 'Score', inherentlyMature: false },
  { uuid: '0fd24d62-7643-41d7-84c7-8ff8b90b6286', numericId: '8188', name: 'Lacey Starr Productions', inherentlyMature: true },
  { uuid: '4cc7db05-d56d-441b-80e9-1ebc34ec8821', numericId: '4532', name: 'Older Women', inherentlyMature: true },
  { uuid: '531cfa3c-6974-4058-8b0f-3755840fdcc9', numericId: '7746', name: 'Mature XXX', inherentlyMature: true },
  { uuid: '5c62afb6-a310-4608-81bf-1eebe24d17cc', numericId: '2202', name: 'Porn Mega Load', inherentlyMature: false },
  { uuid: 'a900a8eb-31c2-42af-9aab-244216184eaa', numericId: '6100', name: 'Mature NL', inherentlyMature: true },
] as const;

const INHERENTLY_MATURE_STUDIO_NAMES = new Set(
  FAVORITE_MOVIE_STUDIOS.filter((s) => s.inherentlyMature).map((s) => s.name.toLowerCase())
);
const INHERENTLY_MATURE_STUDIO_IDS = new Set<string>(
  FAVORITE_MOVIE_STUDIOS.filter((s) => s.inherentlyMature).flatMap((s) => [s.uuid, s.numericId])
);

const MOVIES_LIBRARY_KEY = 'verified_movies_v1';
const MAX_VERIFIED_MOVIES = 400;
const REJECT_TTL_MS = 5 * 24 * 60 * 60 * 1000;
const MIN_FULL_MOVIE_BYTES = 1.2 * 1024 ** 3; // 1.2 GB floor to exclude short single-scene clips
const SINGLE_SCENE_REGEX = /\b(scene\s*\d+|sc\s*\d+|ep\s*\d+|part\s*\d+\s*of)\b/i;

const NON_MATURE_YOUTH_REGEX =
  /\b(teen|teens|18\+|19\+|barely\s*legal|college|coed|schoolgirl|sorority|young\s*(girl|girls|babe|babes|chick|chicks|slut|sluts|whore|whores)|fresh\s*out\s*of\s*high\s*school|high\s*school|virgin|babysitter|stepdaughter|daughter|lil\s*sis|little\s*sister|cheerleader|prom|naughty\s*student|18\s*year|19\s*year)\b/i;

const MATURE_SIGNAL_REGEX =
  /\b(mature|milf|milfs|cougar|cougars|older\s*wom[ae]n|older\s*lad(y|ies)|mom|moms|mommy|mother|mothers|housewife|housewives|granny|grannies|gilf|grandma|grandmas|30\+|40\+|50\+|60\+|aunt|stepmom|step-?mom|wife|wives|over\s*40|over\s*50|over\s*60|mature\s*nl|mature\s*xxx)\b/i;

/**
 * Strict mature/MILF/older filter for Full Movies.
 * Rejects any youth/teen/college titles and requires either an inherently mature studio
 * or explicit mature/MILF/cougar/older/mom/granny/housewife/30+/40+/50+ signals.
 */
export function isMatureFullMovie(item: NormalizedMediaItem): boolean {
  const haystack = [
    item.title,
    item.description || '',
    item.site?.name || '',
    ...(item.tags || []),
  ].join(' ');

  if (NON_MATURE_YOUTH_REGEX.test(haystack)) return false;

  const siteId = (item.site?.id || '').toLowerCase();
  const siteName = (item.site?.name || '').toLowerCase();
  if (INHERENTLY_MATURE_STUDIO_IDS.has(siteId) || INHERENTLY_MATURE_STUDIO_NAMES.has(siteName)) {
    return true;
  }

  return MATURE_SIGNAL_REGEX.test(haystack);
}

export function isFullMovieCandidate(hit: IndexerResult): boolean {
  if (hit.matchScore < 40) return false;
  if (SINGLE_SCENE_REGEX.test(hit.title)) return false;
  if (hit.sizeBytes > 0 && hit.sizeBytes < MIN_FULL_MOVIE_BYTES) return false;
  return true;
}

export interface MovieHarvestSource {
  key: string;
  label: string;
  siteId?: string;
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

  // Prioritize the user's top watched/liked scene tags (paired with "mature"/"milf" if not already mature)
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
  streamSource: 'easynews' | 'torbox';
  verifiedAt: number;
}

export interface VerifiedMoviesLibrary {
  movies: VerifiedMovieRecord[];
  rejectedIds: Record<string, number>;
  nextPage: number;
  sourceIndex: number;
  sourcePages: Record<string, number>;
  updatedAt: number;
}

export function emptyVerifiedMoviesLibrary(): VerifiedMoviesLibrary {
  return { movies: [], rejectedIds: {}, nextPage: 1, sourceIndex: 0, sourcePages: {}, updatedAt: 0 };
}

export async function loadVerifiedMovies(kv?: KVNamespace): Promise<VerifiedMoviesLibrary> {
  if (!kv) return emptyVerifiedMoviesLibrary();
  try {
    const raw = (await kv.get(MOVIES_LIBRARY_KEY, 'json')) as Partial<VerifiedMoviesLibrary> | null;
    if (!raw || typeof raw !== 'object') return emptyVerifiedMoviesLibrary();
    return {
      movies: Array.isArray(raw.movies) ? raw.movies : [],
      rejectedIds: raw.rejectedIds && typeof raw.rejectedIds === 'object' ? raw.rejectedIds : {},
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
    lib.updatedAt = Date.now();
    await kv.put(MOVIES_LIBRARY_KEY, JSON.stringify(lib));
  } catch {
    // Non-fatal
  }
}

export function selectVerifiedMovies(
  lib: VerifiedMoviesLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  if (lib.movies.length === 0) return [];
  const shuffled = rotateShuffle(lib.movies, 30_000, 109);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((m) => m.preview);
}

export interface MovieHarvestResult {
  added: number;
  rejected: number;
  probed: number;
  totalVerified: number;
  nextPage: number;
  sourcesChecked?: string[];
  rawFetched?: number;
  error?: string;
}

/**
 * Background harvester for Full DVD Movies (6 favorite mature studios + tag-matched similar
 * mature movies on ThePornDB -> verified instant-playable on Easynews LAX / TorBox).
 */
export async function runMovieHarvest(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxProbes?: number; siteId?: string } = {}
): Promise<MovieHarvestResult> {
  const maxProbes = opts.maxProbes ?? 12;
  const [lib, profile] = await Promise.all([loadVerifiedMovies(kv), loadTasteProfile(kv)]);

  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(config.enableTorrents && torbox.isConfigured);

  if (!kv || !tpdb.isConfigured || (!useEasynews && !useTorbox)) {
    return {
      added: 0,
      rejected: 0,
      probed: 0,
      totalVerified: lib.movies.length,
      nextPage: lib.nextPage,
      error: !tpdb.isConfigured ? 'tpdb_unconfigured' : 'missing_kv_or_providers',
    };
  }

  const now = Date.now();
  const cleanRejected: Record<string, number> = {};
  for (const [id, ts] of Object.entries(lib.rejectedIds)) {
    if (now - ts < REJECT_TTL_MS) cleanRejected[id] = ts;
  }
  lib.rejectedIds = cleanRejected;

  const sources: MovieHarvestSource[] = opts.siteId
    ? [{ key: `site:${opts.siteId}`, label: opts.siteId, siteId: opts.siteId }]
    : buildMovieHarvestSources(profile);

  const existingIds = new Set(lib.movies.map((m) => m.id));
  const toProbe: Array<{ item: NormalizedMediaItem; addonId: string; queries: string[] }> = [];
  let sourceIdx = lib.sourceIndex % Math.max(1, sources.length);
  let rawFetched = 0;
  let lastError: string | undefined;
  const sourcesChecked: string[] = [];

  // Pull up to 4 sources per harvest pass so every run mixes studios + tag-matched movies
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
      if (!isAllowedMediaItem(item, config.contentFilter, { minYear: 2008 })) continue;
      if (!isMatureFullMovie(item)) continue;
      const addonId = buildAddonId(item.source, item.kind, item.id);
      if (existingIds.has(addonId) || lib.rejectedIds[addonId]) continue;

      const { wave1, wave2 } = buildSearchQueryWaves(item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length === 0) continue;

      existingIds.add(addonId);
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
  const newlyVerified: VerifiedMovieRecord[] = [];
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
            streamSource: 'easynews',
            verifiedAt: now,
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

  // Wave B: Check Knaben + batched TorBox cache for Easynews misses
  if (useTorbox && easynewsMisses.length > 0) {
    const targets = easynewsMisses.slice(0, 6);
    const rest = easynewsMisses.slice(6);

    const torrentLists = await Promise.all(
      targets.map(async (entry) => {
        const hits = await searchKnaben(entry.queries[0], entry.item).catch(() => []);
        const validHashes = hits
          .filter((h) => isFullMovieCandidate(h) && h.infoHash)
          .map((h) => h.infoHash!.toLowerCase());
        return { entry, validHashes };
      })
    );

    const allHashes = torrentLists.flatMap((t) => t.validHashes);
    const cachedHashes =
      allHashes.length > 0
        ? await torbox.checkTorrentCached(allHashes).catch(() => new Set<string>())
        : new Set<string>();

    for (const { entry, validHashes } of torrentLists) {
      if (validHashes.some((h) => cachedHashes.has(h))) {
        newlyVerified.push({
          id: entry.addonId,
          preview: mediaItemToMetaPreview(entry.item),
          date: entry.item.date,
          streamSource: 'torbox',
          verifiedAt: now,
        });
        added++;
      } else {
        lib.rejectedIds[entry.addonId] = now;
        rejected++;
      }
    }
    for (const entry of rest) {
      lib.rejectedIds[entry.addonId] = now;
      rejected++;
    }
  } else {
    for (const entry of easynewsMisses) {
      lib.rejectedIds[entry.addonId] = now;
      rejected++;
    }
  }

  const seen = new Set<string>();
  const merged: VerifiedMovieRecord[] = [];
  for (const m of [...newlyVerified, ...lib.movies]) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      merged.push(m);
    }
  }
  lib.movies = merged.slice(0, MAX_VERIFIED_MOVIES);
  lib.nextPage = page;
  await saveVerifiedMovies(kv, lib);

  return {
    added,
    rejected,
    probed: toProbe.length,
    totalVerified: lib.movies.length,
    nextPage: page,
    sourcesChecked,
    rawFetched,
    ...(lastError ? { error: lastError } : {}),
  };
}

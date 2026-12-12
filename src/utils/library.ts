import { isDownloadReady, TorBoxClient, type TorBoxDownloadItem } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { searchNewznab, type NewznabIndexerConfig } from '../indexers/newznab';
import { buildSearchQueryWaves } from '../indexers/queryBuilder';
import { searchKnaben } from '../indexers/torrents';
import { isAllowedMediaItem, isFemaleGender } from '../providers/filters';
import { buildAddonId, mediaItemToMetaPreview } from '../providers/metadata';
import { StashDbClient } from '../providers/stashdb';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import type { TasteProfile } from './profile';

const LIBRARY_KEY = 'verified_library_v1';
const MAX_LIBRARY_SCENES = 600;
const REJECT_TTL_MS = 4 * 24 * 60 * 60 * 1000; // 4 days before re-checking misses
const STALL_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes before cleaning up stalled auto-cache jobs
export const DEFAULT_DAILY_AUTOCACHE_LIMIT = 15;
const MAX_ACTIVE_TORBOX_SLOTS = 3;
const MAX_QUEUE_PER_RUN = 2;

export interface VerifiedSceneRecord {
  id: string; // e.g. stash:scene:<uuid>
  rawId: string;
  preview: MetaPreview;
  studioId?: string;
  studioName?: string;
  performerIds: string[];
  performerNames: string[];
  tags: string[]; // lowercased tags for fast matching
  date?: string; // YYYY-MM-DD
  durationSeconds?: number;
  popularityScore: number;
  streamSource: 'easynews' | 'torbox';
  verifiedAt: number;
}

export interface PendingCacheEntry {
  sceneId: string;
  protocol: 'usenet' | 'torrent';
  torboxId: number;
  record: VerifiedSceneRecord;
  queuedAt: number;
}

export interface DailyCacheCounter {
  date: string; // YYYY-MM-DD
  count: number;
}

export interface HarvestCursor {
  page: number; // 1..20
  sort: 'POPULARITY' | 'DATE';
  favorites: 'ALL' | 'PERFORMER' | 'STUDIO';
}

export interface VerifiedLibrary {
  scenes: VerifiedSceneRecord[];
  rejectedIds: Record<string, number>;
  pendingCache: PendingCacheEntry[];
  dailyCacheCount: DailyCacheCounter;
  cursor: HarvestCursor;
  updatedAt: number;
}

export function emptyVerifiedLibrary(): VerifiedLibrary {
  return {
    scenes: [],
    rejectedIds: {},
    pendingCache: [],
    dailyCacheCount: { date: '', count: 0 },
    cursor: { page: 1, sort: 'POPULARITY', favorites: 'ALL' },
    updatedAt: 0,
  };
}

export async function loadVerifiedLibrary(kv?: KVNamespace): Promise<VerifiedLibrary> {
  if (!kv) return emptyVerifiedLibrary();
  try {
    const raw = await kv.get(LIBRARY_KEY, 'json');
    if (!raw || typeof raw !== 'object') return emptyVerifiedLibrary();
    const obj = raw as Partial<VerifiedLibrary>;
    return {
      scenes: Array.isArray(obj.scenes) ? obj.scenes : [],
      rejectedIds:
        obj.rejectedIds && typeof obj.rejectedIds === 'object' ? obj.rejectedIds : {},
      pendingCache: Array.isArray(obj.pendingCache) ? obj.pendingCache : [],
      dailyCacheCount:
        obj.dailyCacheCount &&
        typeof obj.dailyCacheCount === 'object' &&
        typeof obj.dailyCacheCount.date === 'string' &&
        typeof obj.dailyCacheCount.count === 'number'
          ? obj.dailyCacheCount
          : { date: '', count: 0 },
      cursor: obj.cursor && typeof obj.cursor === 'object'
        ? {
            page: typeof obj.cursor.page === 'number' && obj.cursor.page >= 1 ? obj.cursor.page : 1,
            sort: obj.cursor.sort === 'DATE' ? 'DATE' : 'POPULARITY',
            favorites:
              obj.cursor.favorites === 'PERFORMER' || obj.cursor.favorites === 'STUDIO'
                ? obj.cursor.favorites
                : 'ALL',
          }
        : { page: 1, sort: 'POPULARITY', favorites: 'ALL' },
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
    };
  } catch {
    return emptyVerifiedLibrary();
  }
}

export async function saveVerifiedLibrary(
  kv: KVNamespace | undefined,
  library: VerifiedLibrary
): Promise<void> {
  if (!kv) return;
  try {
    library.updatedAt = Date.now();
    await kv.put(LIBRARY_KEY, JSON.stringify(library));
  } catch {
    // Non-fatal
  }
}

export function advanceHarvestCursor(cursor: HarvestCursor, reachedEnd: boolean): HarvestCursor {
  const MAX_PAGES = 20;
  if (!reachedEnd && cursor.page < MAX_PAGES) {
    return { ...cursor, page: cursor.page + 1 };
  }
  // Rotate sort -> favorites mode -> back to page 1
  if (cursor.sort === 'POPULARITY') {
    return { page: 1, sort: 'DATE', favorites: cursor.favorites };
  }
  const nextFav: HarvestCursor['favorites'] =
    cursor.favorites === 'ALL'
      ? 'PERFORMER'
      : cursor.favorites === 'PERFORMER'
        ? 'STUDIO'
        : 'ALL';
  return { page: 1, sort: 'POPULARITY', favorites: nextFav };
}

export function toVerifiedRecord(
  item: NormalizedMediaItem,
  streamSource: 'easynews' | 'torbox',
  popularityScore: number
): VerifiedSceneRecord {
  const females = item.performers.filter((p) => !p.gender || isFemaleGender(p.gender));
  return {
    id: buildAddonId(item.source, item.kind, item.id),
    rawId: item.id,
    preview: mediaItemToMetaPreview(item),
    studioId: item.site?.id,
    studioName: item.site?.name,
    performerIds: females.map((p) => p.id).filter(Boolean),
    performerNames: females.map((p) => p.name).filter(Boolean),
    tags: Array.from(new Set(item.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))),
    date: item.date,
    durationSeconds: item.durationSeconds,
    popularityScore,
    streamSource,
    verifiedAt: Date.now(),
  };
}

/**
 * Deterministic rotating Fisher-Yates shuffle. Rotates every `windowMs` (default 30s)
 * so every open/refresh feels fresh while pagination (page 1/2/3...) stays duplicate-free.
 */
export function rotateShuffle<T>(items: T[], windowMs = 30_000, salt = 1): T[] {
  if (items.length <= 1) return items;
  const arr = [...items];
  let seed = ((Math.floor(Date.now() / windowMs) + salt) >>> 0) || 1;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function capVerifiedPerformerRepetition(
  records: VerifiedSceneRecord[],
  maxPerPerformer = 2
): VerifiedSceneRecord[] {
  const counts = new Map<string, number>();
  const out: VerifiedSceneRecord[] = [];
  for (const r of records) {
    const lead = r.performerIds[0] || r.performerNames[0]?.toLowerCase();
    if (!lead) {
      out.push(r);
      continue;
    }
    const cur = counts.get(lead) ?? 0;
    if (cur >= maxPerPerformer) continue;
    counts.set(lead, cur + 1);
    out.push(r);
  }
  return out;
}

const TAG_GROUPS: Record<string, string[]> = {
  milf: ['milf', 'milf (30+)', 'mature', 'cougar', 'stepmom', 'older woman', 'mom'],
  mature: ['mature', 'milf', 'milf (30+)', 'cougar', 'older woman', 'older woman / younger man', 'gilf'],
  'big tits': ['big tits', 'big boobs', 'busty', 'natural tits', 'big natural tits', 'huge tits', 'large breasts'],
  busty: ['busty', 'big tits', 'big boobs', 'natural tits', 'curvy', 'big natural tits'],
  anal: ['anal', 'anal sex', 'anal creampie', 'double penetration', 'double anal', 'atm', 'gape'],
  creampie: ['creampie', 'anal creampie', 'internal cumshot', 'breeding'],
  threesome: ['threesome', 'group sex', 'foursome', 'orgy', 'mmf', 'ffm', 'double penetration', 'gangbang'],
  lesbian: ['lesbian', 'girl on girl', 'ffm', 'threesome', 'pussy licking', 'tribbing'],
  lingerie: ['lingerie', 'stockings', 'pantyhose', 'fishnets', 'high heels', 'garter belt', 'corset', 'dress'],
  pov: ['pov', 'point of view'],
  roleplay: ['roleplay', 'office', 'secretary', 'teacher', 'boss', 'maid', 'nurse', 'neighbor', 'massage'],
  interracial: ['interracial', 'bbc', 'black man'],
  'double penetration': ['double penetration', 'dp', 'double anal', 'double vaginal', 'mmf'],
  blonde: ['blonde', 'redhead', 'ginger'],
};

export function recordMatchesTagGroup(record: VerifiedSceneRecord, rawTag: string): boolean {
  const key = rawTag.trim().toLowerCase();
  const terms = TAG_GROUPS[key] || [key];
  const titleLower = record.preview.name.toLowerCase();
  const studioLower = (record.studioName || '').toLowerCase();

  for (const term of terms) {
    if (record.tags.some((t) => t === term || t.includes(term))) return true;
    if (term.length >= 4 && (titleLower.includes(term) || studioLower.includes(term))) return true;
  }
  return false;
}

export function selectRecommendedFromLibrary(
  library: VerifiedLibrary,
  profile: TasteProfile,
  excludeIds: Set<string>,
  page = 1
): MetaPreview[] {
  const watchedTagsLower = new Map<string, number>(
    Object.entries(profile.tagWeights || {}).map(([k, v]) => [k.toLowerCase(), v])
  );

  const eligible = library.scenes.filter((r) => !excludeIds.has(r.id));
  if (eligible.length === 0) return [];

  const scored = eligible
    .map((r, idx) => {
      let score = r.popularityScore;
      if (r.studioId && profile.studioWeights?.[r.studioId]) {
        score += Math.min(20, profile.studioWeights[r.studioId].count * 5);
      }
      for (const pid of r.performerIds) {
        if (profile.performerWeights?.[pid]) {
          score += Math.min(24, profile.performerWeights[pid].count * 6);
        }
      }
      let matchedTags = 0;
      for (const t of r.tags) {
        const w = watchedTagsLower.get(t);
        if (w) {
          score += Math.min(8, w * 3);
          matchedTags++;
        }
      }
      if (matchedTags >= 3) score += 10;
      return { r, idx, score };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((x) => x.r);

  // Rotate top 60% of personalized pool for fresh variety while preserving high relevance
  const topBand = rotateShuffle(scored.slice(0, Math.max(50, Math.ceil(scored.length * 0.5))), 30_000, 17);
  const restBand = rotateShuffle(scored.slice(topBand.length), 30_000, 19);
  const combined = capVerifiedPerformerRepetition([...topBand, ...restBand], 2);
  const start = (page - 1) * 25;
  return combined.slice(start, start + 25).map((r) => r.preview);
}

export function selectEndlessShuffleFromLibrary(
  library: VerifiedLibrary,
  profile: TasteProfile,
  page = 1
): MetaPreview[] {
  const watchedSet = new Set(profile.watchedIds || []);
  const unwatched = library.scenes.filter((r) => !watchedSet.has(r.id));
  const pool = unwatched.length >= 25 ? unwatched : library.scenes;
  const shuffled = rotateShuffle(pool, 30_000, 41);
  const start = (page - 1) * 25;
  return shuffled.slice(start, start + 25).map((r) => r.preview);
}

export function selectPopularFromLibrary(library: VerifiedLibrary, page = 1): MetaPreview[] {
  const byPop = [...library.scenes].sort((a, b) => b.popularityScore - a.popularityScore);
  const topPool = rotateShuffle(byPop.slice(0, Math.min(120, byPop.length)), 30_000, 31);
  const rest = rotateShuffle(byPop.slice(topPool.length), 30_000, 37);
  const ordered = capVerifiedPerformerRepetition([...topPool, ...rest], 2);
  const start = (page - 1) * 25;
  return ordered.slice(start, start + 25).map((r) => r.preview);
}

export function selectThrowbacksFromLibrary(library: VerifiedLibrary, page = 1): MetaPreview[] {
  const throwbacks = library.scenes.filter((r) => {
    if (!r.date) return false;
    const year = Number.parseInt(r.date.slice(0, 4), 10);
    return year >= 2012 && year <= 2021;
  });
  const shuffled = rotateShuffle(throwbacks, 30_000, 53);
  const start = (page - 1) * 25;
  return shuffled.slice(start, start + 25).map((r) => r.preview);
}

export function selectLongScenesFromLibrary(library: VerifiedLibrary, page = 1): MetaPreview[] {
  const longOnes = library.scenes.filter((r) => (r.durationSeconds ?? 0) >= 2400);
  const shuffled = rotateShuffle(longOnes, 30_000, 67);
  const start = (page - 1) * 25;
  return shuffled.slice(start, start + 25).map((r) => r.preview);
}

export function selectTagFromLibrary(
  library: VerifiedLibrary,
  tag: string,
  page = 1
): MetaPreview[] {
  const matches = library.scenes.filter((r) => recordMatchesTagGroup(r, tag));
  if (matches.length === 0) return [];
  const shuffled = rotateShuffle(matches, 30_000, tag.length + 13);
  const capped = capVerifiedPerformerRepetition(shuffled, 2);
  const finalPool = capped.length >= 25 ? capped : shuffled;
  const start = (page - 1) * 25;
  return finalPool.slice(start, start + 25).map((r) => r.preview);
}

const SPOTLIGHT_NICHES = [
  'creampie',
  'lingerie',
  'pov',
  'roleplay',
  'interracial',
  'double penetration',
  'blonde',
];

export function selectDynamicNicheSpotlight(library: VerifiedLibrary, page = 1): MetaPreview[] {
  const richNiches = SPOTLIGHT_NICHES.filter(
    (niche) => library.scenes.filter((r) => recordMatchesTagGroup(r, niche)).length >= 12
  );
  const pool = richNiches.length > 0 ? richNiches : SPOTLIGHT_NICHES;
  // Rotate spotlight niche every 3 hours automatically
  const idx = Math.floor(Date.now() / (3 * 60 * 60 * 1000)) % pool.length;
  const chosen = pool[idx];
  const matches = selectTagFromLibrary(library, chosen, page);
  if (matches.length >= 10) return matches;
  // Fallback to endless shuffle if library is still small
  return selectEndlessShuffleFromLibrary(library, {
    recentWatched: [],
    watchedIds: [],
    tagWeights: {},
    studioWeights: {},
    performerWeights: {},
    backupQueue: [],
    updatedAt: 0,
  }, page);
}

export function getDailyCacheCount(library: VerifiedLibrary, todayStr: string): number {
  return library.dailyCacheCount.date === todayStr ? library.dailyCacheCount.count : 0;
}

export function canQueueMoreAutoCache(
  library: VerifiedLibrary,
  activeDownloads: number,
  todayStr: string,
  maxDaily = DEFAULT_DAILY_AUTOCACHE_LIMIT
): boolean {
  if (activeDownloads >= MAX_ACTIVE_TORBOX_SLOTS) return false;
  return getDailyCacheCount(library, todayStr) < maxDaily;
}

export function pickBestAutoCacheCandidate(candidates: IndexerResult[]): IndexerResult | null {
  const valid = candidates.filter((c) => {
    if (c.isCompilation || c.matchScore < 60) return false;
    if (c.protocol === 'usenet') return Boolean(c.downloadUrl);
    if (c.protocol === 'torrent') return Boolean(c.magnetUrl) && (c.seeders ?? 0) >= 2;
    return false;
  });
  if (valid.length === 0) return null;

  const resRank = (r: IndexerResult['resolution']) =>
    r === '1080p' ? 4 : r === '2160p' ? 3 : r === '720p' ? 2 : 1;

  return [...valid].sort((a, b) => {
    if (resRank(b.resolution) !== resRank(a.resolution)) {
      return resRank(b.resolution) - resRank(a.resolution);
    }
    return b.matchScore - a.matchScore;
  })[0];
}

export function reconcilePendingCacheJobs(opts: {
  pending: PendingCacheEntry[];
  usenetList: TorBoxDownloadItem[];
  torrentList: TorBoxDownloadItem[];
  now: number;
}): {
  promoted: VerifiedSceneRecord[];
  stillPending: PendingCacheEntry[];
  stalledOrFailed: PendingCacheEntry[];
} {
  const usenetById = new Map(opts.usenetList.map((u) => [u.id, u]));
  const torrentById = new Map(opts.torrentList.map((t) => [t.id, t]));

  const promoted: VerifiedSceneRecord[] = [];
  const stillPending: PendingCacheEntry[] = [];
  const stalledOrFailed: PendingCacheEntry[] = [];

  for (const entry of opts.pending) {
    const job =
      entry.protocol === 'usenet'
        ? usenetById.get(entry.torboxId)
        : torrentById.get(entry.torboxId);

    if (job && isDownloadReady(job)) {
      promoted.push({ ...entry.record, streamSource: 'torbox', verifiedAt: opts.now });
      continue;
    }

    const state = (job?.download_state || '').toLowerCase();
    const isFailed =
      !job ||
      state.includes('error') ||
      state.includes('failed') ||
      state.includes('stalled') ||
      opts.now - entry.queuedAt > STALL_TIMEOUT_MS;

    if (isFailed) {
      stalledOrFailed.push(entry);
    } else {
      stillPending.push(entry);
    }
  }

  return { promoted, stillPending, stalledOrFailed };
}

export interface HarvestResult {
  added: number;
  promoted: number;
  queuedForCache: number;
  cleanedStalled: number;
  rejected: number;
  probed: number;
  totalVerified: number;
  pendingCount: number;
  dailyCached: number;
  cursor: HarvestCursor;
}

/**
 * Background Cron Harvester:
 *  - Phase 1: Promotes completed TorBox auto-cache jobs into Verified Library & cleans up stalled jobs (>30m).
 *  - Phase 2: Incrementally crawls StashDB Favorites (pages 1..20, rotating POPULARITY/DATE and ALL/PERFORMER/STUDIO),
 *    probes up to `maxProbes` unchecked scenes against Easynews + TorBox cached torrents.
 *  - Phase 3: For up to 2 confirmed misses per run (within active-slot & 15/day guardrails), auto-queues
 *    the best 1080p NZB (TorBox Pro, with automatic torrent fallback) into TorBox so past/missing scenes become instant!
 */
export async function runBackgroundHarvest(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxProbes?: number; dailyCacheLimit?: number } = {}
): Promise<HarvestResult> {
  const maxProbes = opts.maxProbes ?? 18;
  const dailyCacheLimit = opts.dailyCacheLimit ?? DEFAULT_DAILY_AUTOCACHE_LIMIT;
  const library = await loadVerifiedLibrary(kv);

  const stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(torbox.isConfigured);
  const today = new Date().toISOString().slice(0, 10);

  if (!kv || !stash.isConfigured || (!useEasynews && !useTorbox)) {
    return {
      added: 0,
      promoted: 0,
      queuedForCache: 0,
      cleanedStalled: 0,
      rejected: 0,
      probed: 0,
      totalVerified: library.scenes.length,
      pendingCount: library.pendingCache.length,
      dailyCached: getDailyCacheCount(library, today),
      cursor: library.cursor,
    };
  }

  const now = Date.now();
  // Prune expired rejected IDs
  const cleanRejected: Record<string, number> = {};
  for (const [id, ts] of Object.entries(library.rejectedIds)) {
    if (now - ts < REJECT_TTL_MS) cleanRejected[id] = ts;
  }
  library.rejectedIds = cleanRejected;

  // Phase 1: Reconcile pending TorBox auto-cache jobs (promote ready, clean up stalled/failed)
  let promotedCount = 0;
  let cleanedStalled = 0;
  let activeDownloads = 0;
  const newlyVerified: VerifiedSceneRecord[] = [];

  if (useTorbox) {
    const [usenetList, torrentList] = await Promise.all([
      torbox.getUsenetList(true).catch(() => []),
      torbox.getTorrentList(true).catch(() => []),
    ]);
    activeDownloads =
      usenetList.filter((u) => !isDownloadReady(u)).length +
      torrentList.filter((t) => !isDownloadReady(t)).length;

    if (library.pendingCache.length > 0) {
      const rec = reconcilePendingCacheJobs({
        pending: library.pendingCache,
        usenetList,
        torrentList,
        now,
      });
      promotedCount = rec.promoted.length;
      cleanedStalled = rec.stalledOrFailed.length;
      newlyVerified.push(...rec.promoted);
      library.pendingCache = rec.stillPending;

      if (rec.stalledOrFailed.length > 0) {
        await Promise.all(
          rec.stalledOrFailed.map((entry) => {
            library.rejectedIds[entry.sceneId] = now;
            return entry.protocol === 'usenet'
              ? torbox.deleteUsenetDownload(entry.torboxId)
              : torbox.deleteTorrent(entry.torboxId);
          })
        );
      }
    }
  }

  const existingIds = new Set([
    ...library.scenes.map((s) => s.id),
    ...library.pendingCache.map((p) => p.sceneId),
    ...newlyVerified.map((s) => s.id),
  ]);

  // Phase 2: Pull up to 3 StashDB pages if current page is already mostly processed
  const toProbe: Array<{ item: NormalizedMediaItem; addonId: string; popScore: number; queries: string[] }> = [];
  let cursor = { ...library.cursor };

  for (let hop = 0; hop < 3 && toProbe.length < maxProbes; hop++) {
    const rawPage = await stash
      .listScenes({
        page: cursor.page,
        perPage: 50,
        favorites: cursor.favorites,
        sort: cursor.sort,
      })
      .catch(() => []);

    const reachedEnd = rawPage.length < 50;
    const basePop = Math.max(10, 100 - (cursor.page - 1) * 4);

    for (let i = 0; i < rawPage.length && toProbe.length < maxProbes; i++) {
      const item = rawPage[i];
      if (item.date && item.date > today) continue;
      if (!isAllowedMediaItem(item, config.contentFilter, { minDurationSeconds: 900, minYear: 2012 })) {
        continue;
      }
      const addonId = buildAddonId(item.source, item.kind, item.id);
      if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;

      const { wave1, wave2 } = buildSearchQueryWaves(item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length === 0) continue;

      existingIds.add(addonId);
      toProbe.push({
        item,
        addonId,
        popScore: Math.max(1, basePop - Math.floor(i / 5)),
        queries,
      });
    }

    cursor = advanceHarvestCursor(cursor, reachedEnd);
    if (rawPage.length === 0) break;
  }

  let added = 0;
  let rejected = 0;
  let queuedForCache = 0;
  const confirmedEasynewsMisses: typeof toProbe = [];

  // Wave A: Easynews in gentle batches of 6
  if (useEasynews && toProbe.length > 0) {
    const BATCH_SIZE = 6;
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
            if (hits.some((h) => h.matchScore >= 40)) {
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
          newlyVerified.push(toVerifiedRecord(entry.item, 'easynews', entry.popScore));
          added++;
        } else if (!timedOut) {
          confirmedEasynewsMisses.push(entry);
        }
      }
    }
  } else {
    confirmedEasynewsMisses.push(...toProbe);
  }

  // Wave B: Knaben + ONE batched TorBox cache check for up to 6 Easynews misses
  const debridTargets = useTorbox && config.enableTorrents ? confirmedEasynewsMisses.slice(0, 6) : [];
  const remainingMisses =
    useTorbox && config.enableTorrents ? confirmedEasynewsMisses.slice(6) : confirmedEasynewsMisses;
  const uncachedCandidates: Array<{ entry: (typeof toProbe)[number]; knabenHits: IndexerResult[] }> = [];

  if (debridTargets.length > 0) {
    const torrentLists = await Promise.all(
      debridTargets.map(async (entry) => {
        const hits = await searchKnaben(entry.queries[0], entry.item).catch(() => []);
        const validHashes = hits
          .filter((h) => h.matchScore >= 40 && h.infoHash)
          .map((h) => h.infoHash!.toLowerCase());
        return { entry, hits, validHashes };
      })
    );

    const allHashes = torrentLists.flatMap((t) => t.validHashes);
    const cachedHashes =
      allHashes.length > 0
        ? await torbox.checkTorrentCached(allHashes).catch(() => new Set<string>())
        : new Set<string>();

    for (const { entry, hits, validHashes } of torrentLists) {
      if (validHashes.some((h) => cachedHashes.has(h))) {
        newlyVerified.push(toVerifiedRecord(entry.item, 'torbox', entry.popScore));
        added++;
      } else {
        uncachedCandidates.push({ entry, knabenHits: hits });
      }
    }
  }

  // Phase 3: Auto-Pre-Cache up to 2 missing/past favorite scenes into TorBox (NZB first with graceful torrent fallback)
  const newznabIndexers: NewznabIndexerConfig[] = [];
  if (config.nzbfinderUrl && config.nzbfinderApiKey) {
    newznabIndexers.push({
      name: 'NZBFinder',
      baseUrl: config.nzbfinderUrl,
      apiKey: config.nzbfinderApiKey,
    });
  }
  if (config.treasuremapsUrl && config.treasuremapsApiKey) {
    newznabIndexers.push({
      name: 'Treasure Maps',
      baseUrl: config.treasuremapsUrl,
      apiKey: config.treasuremapsApiKey,
    });
  }

  let usenetAllowed = newznabIndexers.length > 0;
  for (const { entry, knabenHits } of uncachedCandidates) {
    if (
      useTorbox &&
      queuedForCache < MAX_QUEUE_PER_RUN &&
      canQueueMoreAutoCache(library, activeDownloads, today, dailyCacheLimit)
    ) {
      let queued = false;

      // 3a. Try NZB auto-cache first (great for past/archive scenes; gracefully skips if TorBox plan lacks Usenet)
      if (usenetAllowed) {
        const nzbBatches = await Promise.all(
          newznabIndexers.map((idx) => searchNewznab(idx, entry.queries[0], entry.item).catch(() => []))
        );
        const bestNzb = pickBestAutoCacheCandidate(nzbBatches.flat());
        if (bestNzb?.downloadUrl) {
          try {
            const torboxId = await torbox.createUsenetDownload(bestNzb.downloadUrl, bestNzb.title);
            library.pendingCache.push({
              sceneId: entry.addonId,
              protocol: 'usenet',
              torboxId,
              record: toVerifiedRecord(entry.item, 'torbox', entry.popScore),
              queuedAt: now,
            });
            library.dailyCacheCount = {
              date: today,
              count: getDailyCacheCount(library, today) + 1,
            };
            activeDownloads++;
            queuedForCache++;
            queued = true;
          } catch {
            // If TorBox plan doesn't support Usenet or rejects NZB, disable Usenet for rest of this run & try torrent
            usenetAllowed = false;
          }
        }
      }

      // 3b. Fallback: try seeded torrent auto-cache on TorBox
      if (!queued && config.enableTorrents) {
        const bestTorrent = pickBestAutoCacheCandidate(knabenHits);
        if (bestTorrent?.magnetUrl) {
          try {
            const torboxId = await torbox.createTorrent(bestTorrent.magnetUrl);
            library.pendingCache.push({
              sceneId: entry.addonId,
              protocol: 'torrent',
              torboxId,
              record: toVerifiedRecord(entry.item, 'torbox', entry.popScore),
              queuedAt: now,
            });
            library.dailyCacheCount = {
              date: today,
              count: getDailyCacheCount(library, today) + 1,
            };
            activeDownloads++;
            queuedForCache++;
            queued = true;
          } catch {
            // Non-fatal
          }
        }
      }

      if (queued) continue;
    }

    library.rejectedIds[entry.addonId] = now;
    rejected++;
  }

  for (const entry of remainingMisses) {
    library.rejectedIds[entry.addonId] = now;
    rejected++;
  }

  // Merge newly verified scenes at front, deduplicate, and cap at MAX_LIBRARY_SCENES
  const seenFinal = new Set<string>();
  const mergedScenes: VerifiedSceneRecord[] = [];
  for (const s of [...newlyVerified, ...library.scenes]) {
    if (!seenFinal.has(s.id)) {
      seenFinal.add(s.id);
      mergedScenes.push(s);
    }
  }

  library.scenes = mergedScenes.slice(0, MAX_LIBRARY_SCENES);
  library.cursor = cursor;
  await saveVerifiedLibrary(kv, library);

  return {
    added,
    promoted: promotedCount,
    queuedForCache,
    cleanedStalled,
    rejected,
    probed: toProbe.length,
    totalVerified: library.scenes.length,
    pendingCount: library.pendingCache.length,
    dailyCached: getDailyCacheCount(library, today),
    cursor,
  };
}

import { RealDebridClient } from '../debrid/realdebrid';
import {
  isDownloadFailed,
  isDownloadReady,
  pickMainVideoFile,
  TorBoxClient,
  TorBoxUsenetError,
  type TorBoxDownloadItem,
} from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { getConfiguredNewznabIndexers, searchNewznab } from '../indexers/newznab';
import { searchProwlarr } from '../indexers/prowlarr';
import {
  buildSearchQueryWaves,
  MIN_SCENE_MATCH_SCORE,
  parseReleaseInfo,
  scoreCandidate,
} from '../indexers/queryBuilder';
import {
  searchApibay,
  searchKnaben,
  searchSolidtorrents,
  searchSukebei,
  searchTorrentsCsv,
} from '../indexers/torrents';
import { hasBlockedYouthTag, hasStrictAllowedTag, isAllowedMediaItem, isFemaleGender } from '../providers/filters';
import {
  buildAddonId,
  mediaItemToMetaPreview,
  MetadataService,
  normalizeSceneDedupKey,
} from '../providers/metadata';
import { StashDbClient } from '../providers/stashdb';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import { indexerResultToPlayableEntry, upsertIndexedStreams } from './playableIndex';
import type { TasteProfile } from './profile';

const LIBRARY_KEY = 'verified_library_v1';
const LIBRARY_ISOLATE_TTL_MS = 45_000;
let libraryIsolateCache: { kv: KVNamespace; data: VerifiedLibrary; loadedAt: number } | null = null;

export function resetLibraryCacheForTest(): void {
  libraryIsolateCache = null;
}
const CURRENT_MATCH_VERSION = 2;
const STREAMS_CACHE_KEY = 'verified_streams_v1';
const MAX_LIBRARY_SCENES = 1500;
const MAX_STREAM_CACHE_SCENES = 600;
const REJECT_TTL_MS = 4 * 24 * 60 * 60 * 1000; // 4 days before re-checking misses
const STALL_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes before cleaning up stalled auto-cache jobs
const WATCHED_HIDE_MS = 30 * 24 * 60 * 60 * 1000; // Hide watched scenes from Recs/Shuffle for 30 days
export const DEFAULT_DAILY_AUTOCACHE_LIMIT = 60;
export const HUB_PAGE_SIZE = 30;
export const MAX_ACTIVE_TORBOX_SLOTS = 6; // TorBox Pro has 10 slots -> always leave 4 free for user clicks
const MAX_QUEUE_PER_RUN = 2; // 2 scenes + 2 movies per 5-min cron = max 48 NZBs/hr (< 60/hr limit)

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
  isFavoritePerformer?: boolean;
  streamSource: 'easynews' | 'torbox' | 'rd';
  verifiedAt: number;
  matchVersion?: number;
}

export interface PendingCacheEntry {
  sceneId: string;
  protocol: 'usenet' | 'torrent' | 'rd';
  torboxId: number;
  rdId?: string;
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
  /** Deep-crawl index across individual Favorite Performers' full filmographies */
  performerIndex?: number;
  mode?: 'PERFORMER_DEEP' | 'FAV_CATALOG';
}

export interface VerifiedLibrary {
  scenes: VerifiedSceneRecord[];
  rejectedIds: Record<string, number>;
  pendingCache: PendingCacheEntry[];
  dailyCacheCount: DailyCacheCounter;
  dailyDiscoveryCount?: DailyCacheCounter;
  cursor: HarvestCursor;
  updatedAt: number;
}

export function emptyVerifiedLibrary(): VerifiedLibrary {
  return {
    scenes: [],
    rejectedIds: {},
    pendingCache: [],
    dailyCacheCount: { date: '', count: 0 },
    dailyDiscoveryCount: { date: '', count: 0 },
    cursor: { page: 1, sort: 'POPULARITY', favorites: 'ALL', performerIndex: 0, mode: 'PERFORMER_DEEP' },
    updatedAt: 0,
  };
}

export async function loadVerifiedLibrary(kv?: KVNamespace): Promise<VerifiedLibrary> {
  if (!kv) return emptyVerifiedLibrary();
  const now = Date.now();
  if (
    libraryIsolateCache &&
    libraryIsolateCache.kv === kv &&
    now - libraryIsolateCache.loadedAt < LIBRARY_ISOLATE_TTL_MS
  ) {
    return libraryIsolateCache.data;
  }
  try {
    const raw = await kv.get(LIBRARY_KEY, 'json');
    if (!raw || typeof raw !== 'object') return emptyVerifiedLibrary();
    const obj = raw as Partial<VerifiedLibrary>;
    const data: VerifiedLibrary = {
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
      dailyDiscoveryCount:
        obj.dailyDiscoveryCount &&
        typeof obj.dailyDiscoveryCount === 'object' &&
        typeof obj.dailyDiscoveryCount.date === 'string' &&
        typeof obj.dailyDiscoveryCount.count === 'number'
          ? obj.dailyDiscoveryCount
          : { date: '', count: 0 },
      cursor: obj.cursor && typeof obj.cursor === 'object'
        ? {
            page: typeof obj.cursor.page === 'number' && obj.cursor.page >= 1 ? obj.cursor.page : 1,
            sort: obj.cursor.sort === 'DATE' ? 'DATE' : 'POPULARITY',
            favorites:
              obj.cursor.favorites === 'PERFORMER' || obj.cursor.favorites === 'STUDIO'
                ? obj.cursor.favorites
                : 'ALL',
            performerIndex:
              typeof obj.cursor.performerIndex === 'number' ? obj.cursor.performerIndex : 0,
            mode: obj.cursor.mode === 'FAV_CATALOG' ? 'FAV_CATALOG' : 'PERFORMER_DEEP',
          }
        : { page: 1, sort: 'POPULARITY', favorites: 'ALL', performerIndex: 0, mode: 'PERFORMER_DEEP' },
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
    };
    libraryIsolateCache = { kv, data, loadedAt: now };
    return data;
  } catch {
    return emptyVerifiedLibrary();
  }
}

export function isTorboxOrEasynewsScene(r: VerifiedSceneRecord): boolean {
  if (r.streamSource !== 'torbox' && r.streamSource !== 'easynews') return false;
  const hay = [
    r.preview.name,
    r.preview.description || '',
    r.studioName || '',
    ...(r.tags || []),
    ...(r.preview.genres || []),
  ].join(' ');
  return !hasBlockedYouthTag(hay);
}

/**
 * Returns a shallow copy of VerifiedLibrary containing ONLY scenes verified
 * playable on TorBox or Easynews (never Real-Debrid-only or unverified items).
 */
export function filterLibraryToTorboxOrEasynews(library: VerifiedLibrary): VerifiedLibrary {
  return {
    ...library,
    scenes: library.scenes.filter(isTorboxOrEasynewsScene),
  };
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
  if (cursor.sort === 'POPULARITY') {
    return { ...cursor, page: 1, sort: 'DATE' };
  }
  const nextFav: HarvestCursor['favorites'] =
    cursor.favorites === 'ALL'
      ? 'PERFORMER'
      : cursor.favorites === 'PERFORMER'
        ? 'STUDIO'
        : 'ALL';
  return { ...cursor, page: 1, sort: 'POPULARITY', favorites: nextFav };
}

export function toVerifiedRecord(
  item: NormalizedMediaItem,
  streamSource: 'easynews' | 'torbox' | 'rd',
  popularityScore: number,
  isFavoritePerformer = false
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
    isFavoritePerformer,
    streamSource,
    verifiedAt: Date.now(),
    matchVersion: CURRENT_MATCH_VERSION,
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

/**
 * Returns scene IDs watched within the last 30 days so watched videos are hidden from
 * Recommendations & Endless Shuffle for 30 days, then rotate back in automatically.
 */
export function getRecentWatchedIds30d(profile: TasteProfile, now = Date.now()): Set<string> {
  const ids = new Set<string>();
  for (const entry of profile.recentWatched || []) {
    if (!entry.watchedAt || now - entry.watchedAt <= WATCHED_HIDE_MS) {
      ids.add(entry.id);
    }
  }
  // If profile only has watchedIds without recentWatched entries (e.g. unit tests)
  if ((profile.recentWatched || []).length === 0) {
    for (const id of profile.watchedIds || []) ids.add(id);
  }
  return ids;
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

const NICHE_INDIE_REGEX =
  /\b(onlyfans|manyvids|clips4sale|fansly|amateur|homemade|solo|fetish|bdsm|bondage|femdom|domination|foot|feet|lingerie|stockings|pantyhose|hotwife|cuckold|swingers|roleplay|pov|voyeur|public|outdoor|custom|indie|vintage|cougar|gilf|taboo|massage|oil|nylon)\b/i;

export function isNicheIndieRecord(record: VerifiedSceneRecord): boolean {
  if ((record.durationSeconds ?? 1800) < 1080) return true; // Short indie/niche clips (< 18 min)
  const hay = [record.studioName, record.preview.name, ...record.tags].filter(Boolean).join(' ');
  return NICHE_INDIE_REGEX.test(hay);
}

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

/**
 * Recommended For You: weighted 40% Watch History + 40% Favorite Performers + 20% Tags,
 * 70/30 Favorite Performers vs Favorite Studios balance, hides 30-day watched scenes.
 */
export function selectRecommendedFromLibrary(
  library: VerifiedLibrary,
  profile: TasteProfile,
  excludeIds: Set<string>,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const watchedTagsLower = new Map<string, number>(
    Object.entries(profile.tagWeights || {}).map(([k, v]) => [k.toLowerCase(), v])
  );

  const eligible = library.scenes.filter((r) => !excludeIds.has(r.id));
  if (eligible.length === 0) return [];

  const scored = eligible
    .map((r, idx) => {
      // Base popularity (scaled)
      let score = Math.round(r.popularityScore * 0.25);

      // 40% Favorite Performer boost
      if (r.isFavoritePerformer) score += 40;

      // 40% Watch History (performers + studios)
      if (r.studioId && profile.studioWeights?.[r.studioId]) {
        score += Math.min(20, profile.studioWeights[r.studioId].count * 6);
      }
      for (const pid of r.performerIds) {
        if (profile.performerWeights?.[pid]) {
          score += Math.min(28, profile.performerWeights[pid].count * 8);
        }
      }

      // 20% Tags overlap
      let matchedTags = 0;
      for (const t of r.tags) {
        const w = watchedTagsLower.get(t);
        if (w) {
          score += Math.min(6, w * 2);
          matchedTags++;
        }
      }
      if (matchedTags >= 3) score += 8;

      return { r, idx, score };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((x) => x.r);

  const topBand = rotateShuffle(scored.slice(0, Math.max(60, Math.ceil(scored.length * 0.5))), 30_000, 17);
  const restBand = rotateShuffle(scored.slice(topBand.length), 30_000, 19);
  const combined = capVerifiedPerformerRepetition([...topBand, ...restBand], 2);
  const start = (page - 1) * pageSize;
  return combined.slice(start, start + pageSize).map((r) => r.preview);
}

const GENERIC_SCENE_TAGS = new Set([
  'hardcore',
  'vaginal',
  'vaginal sex',
  'sex',
  'straight',
  'caucasian',
  'white',
  'indoors',
  'bedroom',
  'living room',
  'one on one',
  '1 on 1',
  'blowjob',
  'cumshot',
  'facial',
  'cowgirl',
  'doggy style',
  'missionary',
  'hd',
  '4k',
]);

/**
 * Row #1: Newest Releases Scenes — verified instant-playable scenes sorted newest release date first.
 */
export function selectLatestReleasesFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const today = new Date().toISOString().slice(0, 10);
  const eligible = library.scenes.filter((r) => Boolean(r.date) && r.date! <= today);
  const sorted = [...eligible].sort((a, b) => {
    const dateDiff = (b.date || '').localeCompare(a.date || '');
    if (dateDiff !== 0) return dateDiff;
    if (a.isFavoritePerformer !== b.isFavoritePerformer) {
      return a.isFavoritePerformer ? -1 : 1;
    }
    return b.popularityScore - a.popularityScore;
  });
  const capped = capVerifiedPerformerRepetition(sorted, 2);
  const finalPool = capped.length >= pageSize ? capped : sorted;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
}

/**
 * Endless Scenes: strictly Favorite Performers OR scenes whose tags closely match
 * the characteristic tags of the user's Favorite Performers (plus watched tags).
 * Excludes 30-day watched scenes, fresh 30s shuffle, infinite pagination.
 */
export function selectEndlessShuffleFromLibrary(
  library: VerifiedLibrary,
  profile: TasteProfile,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const watched30d = getRecentWatchedIds30d(profile);
  const unwatched = library.scenes.filter((r) => !watched30d.has(r.id));
  const pool = unwatched.length >= pageSize ? unwatched : library.scenes;

  // Build characteristic tag profile from Favorite Performers' scenes + watched tag weights
  const favTagCounts = new Map<string, number>();
  for (const r of library.scenes) {
    if (!r.isFavoritePerformer) continue;
    for (const t of r.tags) {
      const key = t.toLowerCase().trim();
      if (!key || GENERIC_SCENE_TAGS.has(key)) continue;
      favTagCounts.set(key, (favTagCounts.get(key) ?? 0) + 1);
    }
  }
  for (const [t, weight] of Object.entries(profile.tagWeights || {})) {
    const key = t.toLowerCase().trim();
    if (!key || GENERIC_SCENE_TAGS.has(key)) continue;
    favTagCounts.set(key, (favTagCounts.get(key) ?? 0) + weight * 2);
  }
  const topPerformerTags = new Set(
    [...favTagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([tag]) => tag)
  );

  const favPerfScenes = rotateShuffle(
    pool.filter((r) => r.isFavoritePerformer),
    30_000,
    41
  );

  // Only allow non-favorite-performer scenes that share >= 2 characteristic tags with favorite performers
  const closeTagScenes = rotateShuffle(
    pool.filter((r) => {
      if (r.isFavoritePerformer) return false;
      if (topPerformerTags.size === 0) return false;
      let overlap = 0;
      for (const t of r.tags) {
        if (topPerformerTags.has(t.toLowerCase().trim())) {
          overlap++;
          if (overlap >= 2) return true;
        }
      }
      return false;
    }),
    30_000,
    43
  );

  // Interleave ~70% Favorite Performers + ~30% Close-Tag Matches (7:3 ratio)
  let blended: VerifiedSceneRecord[];
  if (favPerfScenes.length > 0 && closeTagScenes.length > 0) {
    blended = [];
    let fi = 0;
    let si = 0;
    while (fi < favPerfScenes.length || si < closeTagScenes.length) {
      for (let k = 0; k < 7 && fi < favPerfScenes.length; k++) blended.push(favPerfScenes[fi++]);
      for (let k = 0; k < 3 && si < closeTagScenes.length; k++) blended.push(closeTagScenes[si++]);
    }
  } else if (favPerfScenes.length > 0) {
    blended = favPerfScenes;
  } else {
    blended = rotateShuffle(pool, 30_000, 41);
  }

  const capped = capVerifiedPerformerRepetition(blended, 2);
  const finalPool = capped.length >= pageSize ? capped : blended;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
}

/**
 * Random Picks For You: random videos tailored to the user's tastes that are STRICTLY
 * verified on either TorBox (preferred #1) or Easynews (#2). Never includes Real-Debrid-only items.
 */
export function selectRandomVerifiedForYou(
  library: VerifiedLibrary,
  profile: TasteProfile,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const watched30d = getRecentWatchedIds30d(profile);
  const eligible = library.scenes.filter(
    (r) =>
      (r.streamSource === 'torbox' || r.streamSource === 'easynews') &&
      !watched30d.has(r.id)
  );
  const basePool =
    eligible.length >= pageSize
      ? eligible
      : library.scenes.filter((r) => r.streamSource === 'torbox' || r.streamSource === 'easynews');

  if (basePool.length === 0) return [];

  // Score by taste tags/performers/studios so random picks still feel tailored
  const tagWeights = new Map<string, number>(
    Object.entries(profile.tagWeights || {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const likedMatches = basePool.filter((r) => {
    if (r.isFavoritePerformer) return true;
    if (r.studioId && profile.studioWeights?.[r.studioId]) return true;
    if (r.performerIds.some((pid) => profile.performerWeights?.[pid])) return true;
    return r.tags.some((t) => tagWeights.has(t.toLowerCase()));
  });
  const pool = likedMatches.length >= pageSize ? likedMatches : basePool;

  // Prefer TorBox-verified videos first, then Easynews-verified videos (both 30s shuffled)
  const torboxShuffled = rotateShuffle(
    pool.filter((r) => r.streamSource === 'torbox'),
    30_000,
    137
  );
  const easynewsShuffled = rotateShuffle(
    pool.filter((r) => r.streamSource === 'easynews'),
    30_000,
    149
  );

  // Interleave ~50/50 when both exist, putting TorBox ahead of Easynews on every pair
  const blended: VerifiedSceneRecord[] = [];
  let ti = 0;
  let ei = 0;
  while (ti < torboxShuffled.length || ei < easynewsShuffled.length) {
    if (ti < torboxShuffled.length) blended.push(torboxShuffled[ti++]);
    if (ei < easynewsShuffled.length) blended.push(easynewsShuffled[ei++]);
  }

  const capped = capVerifiedPerformerRepetition(blended, 2);
  const finalPool = capped.length >= pageSize ? capped : blended;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectNicheIndieFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const matches = library.scenes.filter(isNicheIndieRecord);
  const perfFirst = [
    ...rotateShuffle(matches.filter((r) => r.isFavoritePerformer), 30_000, 71),
    ...rotateShuffle(matches.filter((r) => !r.isFavoritePerformer), 30_000, 73),
  ];
  const capped = capVerifiedPerformerRepetition(perfFirst, 2);
  const finalPool = capped.length >= pageSize ? capped : perfFirst;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
}

/**
 * Performer Spotlight: MUST spotlight one of the user's Favorite Performers.
 * Strictly groups only scenes tagged isFavoritePerformer === true (and optionally restricts
 * to live favoritePerformerIds when provided).
 */
export function selectPerformerSpotlightFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE,
  favoritePerformerIds?: Set<string>
): MetaPreview[] {
  const favScenes = library.scenes.filter((r) => r.isFavoritePerformer);
  const byPerf = new Map<string, VerifiedSceneRecord[]>();
  for (const r of favScenes) {
    for (const pid of r.performerIds) {
      if (favoritePerformerIds && favoritePerformerIds.size > 0 && !favoritePerformerIds.has(pid)) {
        continue;
      }
      const list = byPerf.get(pid) || [];
      list.push(r);
      byPerf.set(pid, list);
    }
  }
  let richPerformers = [...byPerf.entries()]
    .filter(([, list]) => list.length >= 4)
    .sort((a, b) => a[0].localeCompare(b[0]));

  // Fallback to any favorite performer with >= 2 verified scenes if none have 4+
  if (richPerformers.length === 0) {
    richPerformers = [...byPerf.entries()]
      .filter(([, list]) => list.length >= 2)
      .sort((a, b) => a[0].localeCompare(b[0]));
  }

  if (richPerformers.length === 0) return [];
  // Pick a random favorite spotlight performer rotating every 30s
  const seed = ((Math.floor(Date.now() / 30_000) * 2654435761) >>> 0) % richPerformers.length;
  const [, chosenScenes] = richPerformers[seed];
  const shuffled = rotateShuffle(chosenScenes, 30_000, 83);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectHiddenGemsFromLibrary(
  library: VerifiedLibrary,
  profile: TasteProfile,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const watched30d = getRecentWatchedIds30d(profile);
  const gems = library.scenes.filter(
    (r) => !watched30d.has(r.id) && (r.popularityScore <= 70 || isNicheIndieRecord(r))
  );
  const sorted = [
    ...rotateShuffle(gems.filter((r) => r.isFavoritePerformer), 30_000, 89),
    ...rotateShuffle(gems.filter((r) => !r.isFavoritePerformer), 30_000, 97),
  ];
  const capped = capVerifiedPerformerRepetition(sorted, 2);
  const finalPool = capped.length >= pageSize ? capped : sorted;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectPopularFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const byPop = [...library.scenes].sort((a, b) => b.popularityScore - a.popularityScore);
  const topPool = rotateShuffle(byPop.slice(0, Math.min(150, byPop.length)), 30_000, 31);
  const rest = rotateShuffle(byPop.slice(topPool.length), 30_000, 37);
  const ordered = capVerifiedPerformerRepetition([...topPool, ...rest], 2);
  const start = (page - 1) * pageSize;
  return ordered.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectThrowbacksFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const throwbacks = library.scenes.filter((r) => {
    if (!r.date) return false;
    const year = Number.parseInt(r.date.slice(0, 4), 10);
    return year >= 2012 && year <= 2021;
  });
  const shuffled = rotateShuffle(throwbacks, 30_000, 53);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectLongScenesFromLibrary(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const longOnes = library.scenes.filter((r) => (r.durationSeconds ?? 0) >= 2400);
  const shuffled = rotateShuffle(longOnes, 30_000, 67);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((r) => r.preview);
}

export function selectTagFromLibrary(
  library: VerifiedLibrary,
  tag: string,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const matches = library.scenes.filter((r) => recordMatchesTagGroup(r, tag));
  if (matches.length === 0) return [];
  const shuffled = rotateShuffle(matches, 30_000, tag.length + 13);
  const capped = capVerifiedPerformerRepetition(shuffled, 2);
  const finalPool = capped.length >= pageSize ? capped : shuffled;
  const start = (page - 1) * pageSize;
  return finalPool.slice(start, start + pageSize).map((r) => r.preview);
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

export function selectDynamicNicheSpotlight(
  library: VerifiedLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  const richNiches = SPOTLIGHT_NICHES.filter(
    (niche) => library.scenes.filter((r) => recordMatchesTagGroup(r, niche)).length >= 12
  );
  const pool = richNiches.length > 0 ? richNiches : SPOTLIGHT_NICHES;
  const idx = Math.floor(Date.now() / (3 * 60 * 60 * 1000)) % pool.length;
  const chosen = pool[idx];
  const matches = selectTagFromLibrary(library, chosen, page, pageSize);
  if (matches.length >= 10) return matches;
  return selectEndlessShuffleFromLibrary(
    library,
    {
      recentWatched: [],
      watchedIds: [],
      tagWeights: {},
      studioWeights: {},
      performerWeights: {},
      backupQueue: [],
      updatedAt: 0,
    },
    page,
    pageSize
  );
}

export function getDailyCacheCount(library: VerifiedLibrary, todayStr: string): number {
  return library.dailyCacheCount.date === todayStr ? library.dailyCacheCount.count : 0;
}

export function getDailyDiscoveryCount(library: VerifiedLibrary, todayStr: string): number {
  return library.dailyDiscoveryCount?.date === todayStr ? library.dailyDiscoveryCount.count : 0;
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

function isSweetSpot1080pMp4(c: IndexerResult): boolean {
  return (
    c.resolution === '1080p' &&
    c.container === 'mp4' &&
    (!c.sizeBytes || (c.sizeBytes >= 1024 ** 3 && c.sizeBytes <= 3.5 * 1024 ** 3))
  );
}

export function pickOrderedAutoCacheNzbs(candidates: IndexerResult[]): IndexerResult[] {
  const valid = candidates.filter(
    (c) => !c.isCompilation && c.matchScore >= 60 && c.protocol === 'usenet' && Boolean(c.downloadUrl)
  );
  const resRank = (r: IndexerResult['resolution']) =>
    r === '1080p' ? 4 : r === '2160p' ? 3 : r === '720p' ? 2 : 1;

  return [...valid].sort((a, b) => {
    const sweetDiff = Number(isSweetSpot1080pMp4(b)) - Number(isSweetSpot1080pMp4(a));
    if (sweetDiff !== 0) return sweetDiff;
    const h264Diff = Number(b.codec === 'H.264') - Number(a.codec === 'H.264');
    if (h264Diff !== 0) return h264Diff;
    if (Math.floor(b.matchScore / 10) !== Math.floor(a.matchScore / 10)) {
      return b.matchScore - a.matchScore;
    }
    return resRank(b.resolution) - resRank(a.resolution);
  });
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
    const sweetDiff = Number(isSweetSpot1080pMp4(b)) - Number(isSweetSpot1080pMp4(a));
    if (sweetDiff !== 0) return sweetDiff;
    if (resRank(b.resolution) !== resRank(a.resolution)) {
      return resRank(b.resolution) - resRank(a.resolution);
    }
    return b.matchScore - a.matchScore;
  })[0];
}

export function hasMatchingTorboxDownload(
  readyItems: TorBoxDownloadItem[],
  item: NormalizedMediaItem
): boolean {
  if (readyItems.length === 0) return false;
  for (const dl of readyItems) {
    const mainFile = pickMainVideoFile(dl.files);
    const title = dl.name || mainFile?.short_name || mainFile?.name || '';
    if (!title) continue;
    if (parseReleaseInfo(title).isJunk) continue;
    const score = Math.max(
      scoreCandidate(title, item),
      mainFile?.short_name ? scoreCandidate(mainFile.short_name, item) : 0
    );
    if (score >= MIN_SCENE_MATCH_SCORE) return true;
  }
  return false;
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
    if (entry.protocol === 'rd') {
      // Real-Debrid entries are promoted immediately when added with seeders >= 2
      promoted.push({ ...entry.record, streamSource: 'rd', verifiedAt: opts.now });
      continue;
    }

    const job =
      entry.protocol === 'usenet'
        ? usenetById.get(entry.torboxId)
        : torrentById.get(entry.torboxId);

    if (job && isDownloadReady(job)) {
      promoted.push({ ...entry.record, streamSource: 'torbox', verifiedAt: opts.now });
      continue;
    }

    const isFailed =
      !job || isDownloadFailed(job) || opts.now - entry.queuedAt > STALL_TIMEOUT_MS;

    if (isFailed) {
      stalledOrFailed.push(entry);
    } else {
      stillPending.push(entry);
    }
  }

  return { promoted, stillPending, stalledOrFailed };
}

interface StreamCacheMap {
  entries: Record<string, { results: IndexerResult[]; updatedAt: number }>;
}

const STREAM_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (Easynews sig tokens stay fresh)

/**
 * Loads globally replicated pre-warmed stream candidates from Cloudflare KV (<30ms from Australia).
 */
export async function loadPrewarmedStreams(
  kv: KVNamespace | undefined,
  sceneId: string
): Promise<IndexerResult[] | null> {
  if (!kv) return null;
  try {
    const raw = (await kv.get(STREAMS_CACHE_KEY, 'json')) as StreamCacheMap | null;
    const entry = raw?.entries?.[sceneId];
    if (!entry || !Array.isArray(entry.results) || entry.results.length === 0) return null;
    if (Date.now() - entry.updatedAt > STREAM_CACHE_TTL_MS) return null;
    return entry.results;
  } catch {
    return null;
  }
}

export async function savePrewarmedStreamsBatch(
  kv: KVNamespace | undefined,
  updates: Array<{ sceneId: string; results: IndexerResult[] }>
): Promise<void> {
  if (!kv || updates.length === 0) return;
  try {
    const now = Date.now();
    const existing = ((await kv.get(STREAMS_CACHE_KEY, 'json')) as StreamCacheMap | null)?.entries || {};
    const merged: StreamCacheMap['entries'] = {};

    // Keep non-expired existing entries
    for (const [id, val] of Object.entries(existing)) {
      if (val && now - val.updatedAt <= STREAM_CACHE_TTL_MS && Array.isArray(val.results)) {
        merged[id] = val;
      }
    }
    // Add/update new entries (keep top 4 best results per scene to stay compact in KV)
    for (const u of updates) {
      const top4 = [...u.results]
        .sort((a, b) => b.matchScore - a.matchScore)
        .slice(0, 4);
      if (top4.length > 0) {
        merged[u.sceneId] = { results: top4, updatedAt: now };
      }
    }

    // Cap total cached scenes at MAX_STREAM_CACHE_SCENES (newest first)
    const keys = Object.entries(merged)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_STREAM_CACHE_SCENES);
    const trimmed: StreamCacheMap['entries'] = Object.fromEntries(keys);
    await kv.put(STREAMS_CACHE_KEY, JSON.stringify({ entries: trimmed }));
  } catch {
    // Non-fatal
  }
}

async function preWarmStreamCache(
  sceneId: string,
  results: IndexerResult[],
  kv?: KVNamespace
): Promise<void> {
  if (results.length === 0) return;
  try {
    if (kv) {
      const entries = results
        .filter((r) => r.cached || r.protocol === 'easynews')
        .sort((a, b) => b.matchScore - a.matchScore)
        .slice(0, 3)
        .map((r) => indexerResultToPlayableEntry(r));
      if (entries.length > 0) {
        await upsertIndexedStreams(kv, [{ mediaId: sceneId, streams: entries }]);
      }
    }
  } catch {
    // Non-fatal
  }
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
 * Background Cron Harvester (v2.0):
 *  - Phase 1: Reconciles pending TorBox/RD jobs (promotes ready, cleans stalled > 30m).
 *  - Phase 2: Deep-crawls EVERY Favorite Performer's full filmography FIRST (allowing any duration,
 *    Solo scenes, and soft niche tags for 2012+ HD scenes), then rotates through Favorite Studios & ALL.
 *  - Phase 3: Verifies against Easynews (pre-warming stream cache for <1s clicks!) + TorBox cached torrents,
 *    and auto-caches up to 3 missing scenes/run (40/day cap) into TorBox (NZB + torrent) & Real-Debrid!
 */
export async function runBackgroundHarvest(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxProbes?: number; dailyCacheLimit?: number; resetRejected?: boolean } = {}
): Promise<HarvestResult> {
  const maxProbes = opts.maxProbes ?? 18;
  const dailyCacheLimit = opts.dailyCacheLimit ?? DEFAULT_DAILY_AUTOCACHE_LIMIT;
  const library = await loadVerifiedLibrary(kv);
  if (opts.resetRejected) {
    library.rejectedIds = {};
  }

  const stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(torbox.isConfigured);
  const realDebrid = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
  const useRd = Boolean(config.enableRealDebrid && config.enableTorrents && realDebrid.isConfigured);
  const today = new Date().toISOString().slice(0, 10);

  if (!kv || !stash.isConfigured || (!useEasynews && !useTorbox && !useRd)) {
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
  const cleanRejected: Record<string, number> = {};
  for (const [id, ts] of Object.entries(library.rejectedIds)) {
    if (now - ts < REJECT_TTL_MS) cleanRejected[id] = ts;
  }
  library.rejectedIds = cleanRejected;

  // Phase 1: Reconcile pending TorBox auto-cache jobs & gather completed cloud items for Wave A
  let promotedCount = 0;
  let cleanedStalled = 0;
  let activeDownloads = 0;
  const newlyVerified: VerifiedSceneRecord[] = [];
  let readyCloudItems: TorBoxDownloadItem[] = [];

  if (useTorbox) {
    const [usenetList, torrentList] = await Promise.all([
      torbox.getUsenetList(true).catch(() => []),
      torbox.getTorrentList(true).catch(() => []),
    ]);
    readyCloudItems = [...usenetList, ...torrentList].filter((d) => isDownloadReady(d));
    activeDownloads =
      usenetList.filter((u) => !isDownloadReady(u) && !isDownloadFailed(u)).length +
      torrentList.filter((t) => !isDownloadReady(t) && !isDownloadFailed(t)).length;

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
            if (entry.protocol === 'usenet') return torbox.deleteUsenetDownload(entry.torboxId);
            if (entry.protocol === 'torrent') return torbox.deleteTorrent(entry.torboxId);
            return Promise.resolve();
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

  // Phase 2: Favorite Performers full filmography deep-crawl FIRST, then Co-Star Discovery & Favorite Studios/ALL
  const toProbe: Array<{
    item: NormalizedMediaItem;
    addonId: string;
    popScore: number;
    queries: string[];
    isFavPerf: boolean;
    isDiscovery?: boolean;
  }> = [];
  let cursor: HarvestCursor = { ...library.cursor };

  const favPerformers = await stash
    .listPerformers({
      page: 1,
      perPage: 100,
      femaleOnly: config.contentFilter === 'straight',
      isFavorite: true,
    })
    .catch(() => []);
  const favPerfIds = new Set(favPerformers.map((p) => p.id));

  const existingTitles = new Set(
    library.scenes
      .map((s) => normalizeSceneDedupKey(s.preview.name))
      .filter((k) => k.length >= 6)
  );

  // Harvest scenes from live TPDB favorite sites (including onlytaboo Studio 8061) & favorite performers
  // Strictly gated by: allowed mature/busty tags ONLY + zero youth/crossover tags + TorBox/Easynews-verified
  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  const AVALON_SITE_UUID = '07de19c6-bb04-47a5-8250-54c289efcdc5';
  // 8061 = onlytaboo Studio, 5683 = Lacey Starr (performer-site ad829cbf-9189-416b-a7b2-0a6d69c5b14b)
  const tpdbFavSiteIds = new Set<string>(['8061', '5683', AVALON_SITE_UUID]);
  if (tpdb.isConfigured && toProbe.length < maxProbes) {
    const tpdbFavs = await tpdb.getFavourites().catch(() => ({
      sites: [],
      performers: [],
      scenes: [],
      movies: [],
    }));
    for (const sid of tpdbFavs.sites) tpdbFavSiteIds.add(sid);

    const favSitesList = Array.from(tpdbFavSiteIds);
    const siteIdx = Math.floor(now / (5 * 60_000)) % favSitesList.length;
    const pickedSites = Array.from(
      new Set([favSitesList[siteIdx], favSitesList[(siteIdx + 1) % favSitesList.length]])
    );
    let addedTpdbSite = 0;
    for (const sid of pickedSites) {
      if (addedTpdbSite >= 3 || toProbe.length >= maxProbes) break;
      const sitePage = (Math.floor(now / (5 * 60_000)) % 8) + 1;
      const siteScenes = await tpdb
        .listScenes({ siteId: sid, page: sitePage, perPage: 25 })
        .catch(() => []);
      for (const item of siteScenes) {
        if (addedTpdbSite >= 3 || toProbe.length >= maxProbes) break;
        if (item.date && item.date > today) continue;
        const isAvalon = sid === AVALON_SITE_UUID || (item.site?.name || '').toLowerCase() === 'avalon';
        if (!isAllowedMediaItem(item, config.contentFilter, { minYear: isAvalon ? 0 : 2012 })) continue;
        const tagHay = [item.title, item.description || '', item.site?.name || '', ...item.tags].join(' ');
        if (!hasStrictAllowedTag(tagHay)) continue;
        const addonId = buildAddonId(item.source, item.kind, item.id);
        const titleKey = normalizeSceneDedupKey(item.title);
        if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;
        if (titleKey.length >= 6 && existingTitles.has(titleKey)) continue;
        const { wave1, wave2 } = buildSearchQueryWaves(item);
        const queries = [...wave1, ...wave2].slice(0, 3);
        if (queries.length === 0) continue;
        existingIds.add(addonId);
        if (titleKey.length >= 6) existingTitles.add(titleKey);
        toProbe.push({ item, addonId, popScore: 60, queries, isFavPerf: false });
        addedTpdbSite++;
      }
    }

    if (tpdbFavs.performers.length > 0 && toProbe.length < maxProbes) {
      const perfIdx = Math.floor(now / (5 * 60_000)) % tpdbFavs.performers.length;
      const pickedPerfs = Array.from(
        new Set([
          tpdbFavs.performers[perfIdx],
          tpdbFavs.performers[(perfIdx + 1) % tpdbFavs.performers.length],
        ])
      );
      let addedTpdbPerf = 0;
      for (const pid of pickedPerfs) {
        if (addedTpdbPerf >= 3 || toProbe.length >= maxProbes) break;
        const pScenes = await tpdb
          .listScenes({ performerId: pid, page: 1, perPage: 25 })
          .catch(() => []);
        for (const item of pScenes) {
          if (addedTpdbPerf >= 3 || toProbe.length >= maxProbes) break;
          if (item.date && item.date > today) continue;
          if (!isAllowedMediaItem(item, config.contentFilter, { minYear: 2012, isFavoritePerformer: true })) continue;
          const tagHay = [item.title, item.description || '', item.site?.name || '', ...item.tags].join(' ');
          if (!hasStrictAllowedTag(tagHay)) continue;
          const addonId = buildAddonId(item.source, item.kind, item.id);
          const titleKey = normalizeSceneDedupKey(item.title);
          if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;
          if (titleKey.length >= 6 && existingTitles.has(titleKey)) continue;
          const { wave1, wave2 } = buildSearchQueryWaves(item);
          const queries = [...wave1, ...wave2].slice(0, 3);
          if (queries.length === 0) continue;
          existingIds.add(addonId);
          if (titleKey.length >= 6) existingTitles.add(titleKey);
          toProbe.push({ item, addonId, popScore: 78, queries, isFavPerf: true });
          addedTpdbPerf++;
        }
      }
    }
  }

  if ((cursor.mode ?? 'PERFORMER_DEEP') === 'PERFORMER_DEEP' && favPerformers.length > 0) {
    let pIdx = cursor.performerIndex ?? 0;
    for (let step = 0; step < 3 && toProbe.length < maxProbes; step++) {
      if (pIdx >= favPerformers.length) {
        cursor = { ...cursor, mode: 'FAV_CATALOG', performerIndex: 0 };
        break;
      }
      const perf = favPerformers[pIdx];
      const scenes = await stash
        .listScenes({ performerId: perf.id, page: 1, perPage: 60, sort: 'POPULARITY' })
        .catch(() => []);

      for (let i = 0; i < scenes.length && toProbe.length < maxProbes; i++) {
        const item = scenes[i];
        if (item.date && item.date > today) continue;
        // Relaxed niche/solo/duration filter for Favorite Performers (2012+ HD era kept!)
        if (!isAllowedMediaItem(item, config.contentFilter, { minYear: 2012, isFavoritePerformer: true })) {
          continue;
        }
        const addonId = buildAddonId(item.source, item.kind, item.id);
        const titleKey = normalizeSceneDedupKey(item.title);
        if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;
        if (titleKey.length >= 6 && existingTitles.has(titleKey)) continue;

        const { wave1, wave2 } = buildSearchQueryWaves(item);
        const queries = [...wave1, ...wave2].slice(0, 3);
        if (queries.length === 0) continue;

        existingIds.add(addonId);
        if (titleKey.length >= 6) existingTitles.add(titleKey);
        toProbe.push({
          item,
          addonId,
          popScore: Math.max(20, 95 - Math.floor(i * 1.2)),
          queries,
          isFavPerf: true,
        });
      }
      pIdx++;
    }
    if (cursor.mode !== 'FAV_CATALOG') {
      cursor = { ...cursor, performerIndex: pIdx, mode: 'PERFORMER_DEEP' };
    }
  }

  // Top up remaining probe slots from Favorite Studios / ALL catalog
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
      const isFavPerf = item.performers.some((p) => favPerfIds.has(p.id));
      if (
        !isAllowedMediaItem(item, config.contentFilter, {
          minDurationSeconds: isFavPerf ? undefined : 900,
          minYear: 2012,
          isFavoritePerformer: isFavPerf,
        })
      ) {
        continue;
      }
      const addonId = buildAddonId(item.source, item.kind, item.id);
      const titleKey = normalizeSceneDedupKey(item.title);
      if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;
      if (titleKey.length >= 6 && existingTitles.has(titleKey)) continue;

      const { wave1, wave2 } = buildSearchQueryWaves(item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length === 0) continue;

      existingIds.add(addonId);
      if (titleKey.length >= 6) existingTitles.add(titleKey);
      toProbe.push({
        item,
        addonId,
        popScore: Math.max(1, basePop - Math.floor(i / 5)),
        queries,
        isFavPerf,
      });
    }

    cursor = advanceHarvestCursor(cursor, reachedEnd);
    if (cursor.page === 1 && cursor.sort === 'POPULARITY' && cursor.favorites === 'ALL') {
      cursor.mode = 'PERFORMER_DEEP';
      cursor.performerIndex = 0;
    }
    if (rawPage.length === 0) break;
  }

  // Track B Co-Star Discovery: sample up to 2 scenes from non-favorite female co-stars of recent favorite scenes
  const discoveryBudget = Math.max(1, Math.floor(dailyCacheLimit * 0.3));
  if (
    toProbe.length < maxProbes &&
    getDailyDiscoveryCount(library, today) < discoveryBudget
  ) {
    const coStarIds: string[] = [];
    const seenCoStar = new Set<string>();
    for (const s of library.scenes) {
      if (!s.id.startsWith('stash:') || !s.isFavoritePerformer) continue;
      for (const pid of s.performerIds || []) {
        if (!pid || favPerfIds.has(pid) || seenCoStar.has(pid)) continue;
        seenCoStar.add(pid);
        coStarIds.push(pid);
      }
      if (coStarIds.length >= 24) break;
    }
    if (coStarIds.length > 0) {
      const pickedCoStar = coStarIds[Math.floor(now / (5 * 60_000)) % coStarIds.length];
      const coScenes = await stash
        .listScenes({ performerId: pickedCoStar, page: 1, perPage: 20, sort: 'POPULARITY' })
        .catch(() => []);
      let addedCo = 0;
      for (const item of coScenes) {
        if (addedCo >= 2 || toProbe.length >= maxProbes) break;
        if (item.date && item.date > today) continue;
        if (!isAllowedMediaItem(item, config.contentFilter, { minDurationSeconds: 900, minYear: 2012 })) continue;
        const tagHay = [item.title, item.description || '', item.site?.name || '', ...item.tags].join(' ');
        if (!hasStrictAllowedTag(tagHay)) continue;
        const addonId = buildAddonId(item.source, item.kind, item.id);
        const titleKey = normalizeSceneDedupKey(item.title);
        if (existingIds.has(addonId) || library.rejectedIds[addonId]) continue;
        if (titleKey.length >= 6 && existingTitles.has(titleKey)) continue;
        const { wave1, wave2 } = buildSearchQueryWaves(item);
        const queries = [...wave1, ...wave2].slice(0, 3);
        if (queries.length === 0) continue;
        existingIds.add(addonId);
        if (titleKey.length >= 6) existingTitles.add(titleKey);
        toProbe.push({ item, addonId, popScore: 55, queries, isFavPerf: false, isDiscovery: true });
        addedCo++;
      }
    }
  }

  let added = 0;
  let rejected = 0;
  let queuedForCache = 0;
  const remainingAfterCloud: typeof toProbe = [];
  const confirmedEasynewsMisses: typeof toProbe = [];
  const streamCacheUpdates: Array<{ sceneId: string; results: IndexerResult[] }> = [];

  // Wave A0: Instant TorBox Cloud match (0 external calls, fixes URL-vs-bytes cache blind spot!)
  for (const entry of toProbe) {
    if (useTorbox && hasMatchingTorboxDownload(readyCloudItems, entry.item)) {
      newlyVerified.push(toVerifiedRecord(entry.item, 'torbox', entry.popScore, entry.isFavPerf));
      added++;
    } else {
      remainingAfterCloud.push(entry);
    }
  }

  const newznabIndexers = getConfiguredNewznabIndexers(config);

  // Wave A1: Easynews in gentle batches of 6 (and pre-warm stream cache for <150ms clicks!)
  if (useEasynews && remainingAfterCloud.length > 0) {
    const BATCH_SIZE = 6;
    const TIMEOUT_MS = 4500;
    for (let i = 0; i < remainingAfterCloud.length; i += BATCH_SIZE) {
      const batch = remainingAfterCloud.slice(i, i + BATCH_SIZE);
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
            const good = hits.filter((h) => h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation);
            if (good.length > 0) {
              return { entry, ok: true, timedOut: false, hits: good };
            }
            if (Date.now() - t0 >= TIMEOUT_MS - 150) {
              timedOut = true;
              break;
            }
          }
          return { entry, ok: false, timedOut, hits: [] as IndexerResult[] };
        })
      );

      for (const { entry, ok, timedOut, hits } of results) {
        if (ok) {
          newlyVerified.push(toVerifiedRecord(entry.item, 'easynews', entry.popScore, entry.isFavPerf));
          added++;
          streamCacheUpdates.push({ sceneId: entry.addonId, results: hits });
          await preWarmStreamCache(entry.addonId, hits, kv);
        } else if (!timedOut) {
          confirmedEasynewsMisses.push(entry);
        }
      }
    }
  } else {
    confirmedEasynewsMisses.push(...remainingAfterCloud);
  }

  // Wave B (Usenet-First): NZBFinder + NinjaCentral + Extra Newznab + Knaben + Torrents-CSV + SolidTorrents + Sukebei + optional Prowlarr
  const debridTargets =
    useTorbox || useRd ? confirmedEasynewsMisses.slice(0, 8) : [];
  const remainingMisses =
    useTorbox || useRd
      ? confirmedEasynewsMisses.slice(8)
      : confirmedEasynewsMisses;
  const uncachedCandidates: Array<{
    entry: (typeof toProbe)[number];
    nzbHits: IndexerResult[];
    torrentHits: IndexerResult[];
  }> = [];

  if (debridTargets.length > 0) {
    const candidateBatches: Array<{
      entry: (typeof toProbe)[number];
      nzbHits: IndexerResult[];
      torrentHits: IndexerResult[];
      usenetHashes: string[];
      torrentHashes: string[];
    }> = [];

    const INDEXER_BATCH = 4;
    for (let i = 0; i < debridTargets.length; i += INDEXER_BATCH) {
      const batch = debridTargets.slice(i, i + INDEXER_BATCH);
      const batchResults = await Promise.all(
        batch.map(async (entry) => {
          const runQuery = async (q: string) => {
            const [nzbLists, knaben, csv, solid, sukebei, prowlarr] = await Promise.all([
              Promise.all(
                newznabIndexers.map((idx) => searchNewznab(idx, q, entry.item, 4200).catch(() => []))
              ),
              config.enableTorrents ? searchKnaben(q, entry.item, 4000).catch(() => []) : Promise.resolve([]),
              config.enableTorrents ? searchTorrentsCsv(q, entry.item, 3800).catch(() => []) : Promise.resolve([]),
              config.enableTorrents ? searchSolidtorrents(q, entry.item, 4000).catch(() => []) : Promise.resolve([]),
              config.enableTorrents ? searchSukebei(q, entry.item, 4000).catch(() => []) : Promise.resolve([]),
              config.enableProwlarr && config.prowlarrUrl && config.prowlarrApiKey
                ? searchProwlarr({
                    baseUrl: config.prowlarrUrl,
                    apiKey: config.prowlarrApiKey,
                    query: q,
                    mediaItem: entry.item,
                    includeTorrents: config.enableTorrents,
                  }).catch(() => [])
                : Promise.resolve([]),
            ]);
            const prowlarrNzbs = prowlarr.filter((h) => h.protocol === 'usenet');
            const prowlarrTorrents = prowlarr.filter((h) => h.protocol === 'torrent');
            return {
              nzbs: [...nzbLists.flat(), ...prowlarrNzbs].filter(
                (h) => h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation && Boolean(h.downloadUrl)
              ),
              torrents: [...knaben, ...csv, ...solid, ...sukebei, ...prowlarrTorrents].filter(
                (h) => h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation && Boolean(h.infoHash)
              ),
            };
          };

          let res = await runQuery(entry.queries[0]);
          if (res.nzbs.length === 0 && res.torrents.length === 0 && entry.queries[1]) {
            res = await runQuery(entry.queries[1]);
          }

          const seenTorHash = new Set<string>();
          const torrentHits: IndexerResult[] = [];
          for (const t of res.torrents) {
            const h = t.infoHash!.toLowerCase();
            if (seenTorHash.has(h)) continue;
            seenTorHash.add(h);
            torrentHits.push(t);
          }

          const usenetHashes = res.nzbs
            .map((h) => h.cacheHash?.toLowerCase())
            .filter((h): h is string => Boolean(h));
          const torrentHashes = torrentHits.map((h) => h.infoHash!.toLowerCase());

          return { entry, nzbHits: res.nzbs, torrentHits, usenetHashes, torrentHashes };
        })
      );
      candidateBatches.push(...batchResults);
    }

    const allUsenetHashes = Array.from(new Set(candidateBatches.flatMap((t) => t.usenetHashes)));
    const allTorrentHashes = Array.from(new Set(candidateBatches.flatMap((t) => t.torrentHashes)));
    const [cachedUsenet, cachedTorrents] = useTorbox
      ? await Promise.all([
          allUsenetHashes.length > 0
            ? torbox.checkUsenetCached(allUsenetHashes).catch(() => new Set<string>())
            : Promise.resolve(new Set<string>()),
          allTorrentHashes.length > 0
            ? torbox.checkTorrentCached(allTorrentHashes).catch(() => new Set<string>())
            : Promise.resolve(new Set<string>()),
        ])
      : [new Set<string>(), new Set<string>()];

    for (const { entry, nzbHits, torrentHits, usenetHashes, torrentHashes } of candidateBatches) {
      const hasCachedTorbox =
        usenetHashes.some((h) => cachedUsenet.has(h)) ||
        torrentHashes.some((h) => cachedTorrents.has(h));
      if (hasCachedTorbox) {
        newlyVerified.push(toVerifiedRecord(entry.item, 'torbox', entry.popScore, entry.isFavPerf));
        added++;
      } else {
        uncachedCandidates.push({ entry, nzbHits, torrentHits });
      }
    }
  }

  // Phase 3: Resilient Multi-Indexer Usenet-First Auto-Cache (2/run, 6/10 Pro slots, 70% fav / 30% discovery)
  let usenetAllowed = useTorbox && newznabIndexers.length > 0;
  for (const { entry, nzbHits, torrentHits } of uncachedCandidates) {
    const isDiscoveryItem = Boolean(entry.isDiscovery);
    const discoveryAllowed =
      !isDiscoveryItem || getDailyDiscoveryCount(library, today) < discoveryBudget;

    if (
      (useTorbox || useRd) &&
      discoveryAllowed &&
      queuedForCache < MAX_QUEUE_PER_RUN &&
      canQueueMoreAutoCache(library, activeDownloads, today, dailyCacheLimit)
    ) {
      let queued = false;

      // 3a. Try top NZBs (preferring 1080p MP4 H.264), falling back to a 2nd indexer on single-NZB errors
      if (usenetAllowed && nzbHits.length > 0) {
        const orderedNzbs = pickOrderedAutoCacheNzbs(nzbHits);
        const attempts: IndexerResult[] = [];
        if (orderedNzbs[0]) attempts.push(orderedNzbs[0]);
        const altIndexerNzb = orderedNzbs.find(
          (n) => orderedNzbs[0] && n.indexer !== orderedNzbs[0].indexer
        );
        if (altIndexerNzb) attempts.push(altIndexerNzb);

        for (const nzb of attempts) {
          if (!nzb.downloadUrl) continue;
          try {
            const torboxId = await torbox.createUsenetDownload(nzb.downloadUrl, nzb.title);
            library.pendingCache.push({
              sceneId: entry.addonId,
              protocol: 'usenet',
              torboxId,
              record: toVerifiedRecord(entry.item, 'torbox', entry.popScore, entry.isFavPerf),
              queuedAt: now,
            });
            library.dailyCacheCount = {
              date: today,
              count: getDailyCacheCount(library, today) + 1,
            };
            if (isDiscoveryItem) {
              library.dailyDiscoveryCount = {
                date: today,
                count: getDailyDiscoveryCount(library, today) + 1,
              };
            }
            activeDownloads++;
            queuedForCache++;
            queued = true;
            break;
          } catch (err) {
            if (err instanceof TorBoxUsenetError && err.isPlanOrQuotaError) {
              usenetAllowed = false;
              break;
            }
            // Recoverable single-NZB error: continue to 2nd indexer fallback
          }
        }
      }

      // 3b. Seeded torrent auto-cache on TorBox AND/OR Real-Debrid
      if (!queued && config.enableTorrents) {
        const bestTorrent = pickBestAutoCacheCandidate(torrentHits);
        if (bestTorrent?.magnetUrl) {
          if (useTorbox) {
            try {
              const torboxId = await torbox.createTorrent(bestTorrent.magnetUrl);
              library.pendingCache.push({
                sceneId: entry.addonId,
                protocol: 'torrent',
                torboxId,
                record: toVerifiedRecord(entry.item, 'torbox', entry.popScore, entry.isFavPerf),
                queuedAt: now,
              });
              library.dailyCacheCount = {
                date: today,
                count: getDailyCacheCount(library, today) + 1,
              };
              if (isDiscoveryItem) {
                library.dailyDiscoveryCount = {
                  date: today,
                  count: getDailyDiscoveryCount(library, today) + 1,
                };
              }
              activeDownloads++;
              queuedForCache++;
              queued = true;
            } catch {
              // Fall through to Real-Debrid
            }
          }
          if (!queued && useRd) {
            try {
              const rdId = await realDebrid.addMagnet(bestTorrent.magnetUrl);
              await realDebrid.selectFiles(rdId, 'all').catch(() => undefined);
              newlyVerified.push(toVerifiedRecord(entry.item, 'rd', entry.popScore, entry.isFavPerf));
              library.dailyCacheCount = {
                date: today,
                count: getDailyCacheCount(library, today) + 1,
              };
              added++;
              queuedForCache++;
              queued = true;
            } catch {
              // Non-fatal
            }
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

  // Merge newly verified scenes at front, keep StashDB scenes only, deduplicate by ID + normalized title
  const seenFinal = new Set<string>();
  const seenFinalTitles = new Set<string>();
  const mergedScenes: VerifiedSceneRecord[] = [];
  for (const s of [...newlyVerified, ...library.scenes]) {
    if (!isTorboxOrEasynewsScene(s)) {
      if (s.id.startsWith('tpdb:')) continue;
    }
    if (s.id.startsWith('tpdb:')) {
      const studioLower = (s.studioName || '').toLowerCase();
      const isOnlyTaboo = studioLower.includes('onlytaboo') || studioLower.includes('only taboo');
      const isFavSite = Boolean(s.studioId && tpdbFavSiteIds.has(s.studioId));
      const isTorboxOrEn = s.streamSource === 'torbox' || s.streamSource === 'easynews';
      const tagHay = [
        s.preview.name,
        s.preview.description || '',
        s.studioName || '',
        ...(s.tags || []),
        ...(s.preview.genres || []),
      ].join(' ');
      if ((!isOnlyTaboo && !isFavSite && !s.isFavoritePerformer) || !isTorboxOrEn || !hasStrictAllowedTag(tagHay)) {
        continue;
      }
    }
    if (seenFinal.has(s.id)) continue;
    const titleKey = normalizeSceneDedupKey(s.preview.name);
    if (titleKey.length >= 6 && seenFinalTitles.has(titleKey)) continue;
    seenFinal.add(s.id);
    if (titleKey.length >= 6) seenFinalTitles.add(titleKey);
    mergedScenes.push(s);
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

export async function evictDeadSceneFromKv(
  kv: KVNamespace | undefined,
  sceneId: string
): Promise<void> {
  if (!kv || !sceneId) return;
  try {
    const library = await loadVerifiedLibrary(kv);
    const before = library.scenes.length;
    const next = library.scenes.filter((s) => s.id !== sceneId);
    if (next.length === before) return;
    library.scenes = next;
    library.rejectedIds[sceneId] = Date.now();
    await saveVerifiedLibrary(kv, library);
  } catch {
    // Non-fatal
  }
}

export interface RevalidateResult {
  checked: number;
  kept: number;
  evicted: number;
  remainingLegacy: number;
  totalVerified: number;
}

/**
 * Re-verifies legacy KV scenes (matchVersion !== 2) under strict matching rules in gentle chunks of 2.
 * Keeps valid scenes (stamping matchVersion = 2) and only evicts clean non-error misses.
 */
export async function revalidateLegacyScenes(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  maxChecks = 4
): Promise<RevalidateResult> {
  const library = await loadVerifiedLibrary(kv);
  const legacy = library.scenes.filter((s) => s.matchVersion !== CURRENT_MATCH_VERSION);
  if (!kv || legacy.length === 0) {
    return {
      checked: 0,
      kept: 0,
      evicted: 0,
      remainingLegacy: legacy.length,
      totalVerified: library.scenes.length,
    };
  }

  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(torbox.isConfigured);
  const newznabIndexers = getConfiguredNewznabIndexers(config);
  const metadata = new MetadataService(config);
  const readyCloudItems = useTorbox
    ? await Promise.all([
        torbox.getUsenetList(true).catch(() => []),
        torbox.getTorrentList(true).catch(() => []),
      ]).then(([u, t]) => [...u, ...t].filter((d) => isDownloadReady(d)))
    : [];

  const batch = legacy.slice(0, maxChecks);
  const now = Date.now();
  const keptIds = new Map<string, 'easynews' | 'torbox'>();
  const evictedIds = new Set<string>();

  for (let i = 0; i < batch.length; i += 2) {
    const chunk = batch.slice(i, i + 2);
    await Promise.all(
      chunk.map(async (rec) => {
        const item = await metadata.getMediaItem(rec.id).catch(() => null);
        if (!item) return; // Upstream fetch issue: leave untouched for retry
        if (useTorbox && hasMatchingTorboxDownload(readyCloudItems, item)) {
          keptIds.set(rec.id, 'torbox');
          return;
        }
        const { wave1, wave2 } = buildSearchQueryWaves(item);
        const queries = [...wave1, ...wave2].slice(0, 3);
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
            if (hits.some((h) => h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation)) {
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
          const checkQueries = queries.slice(0, 2);
          const allBatches = await Promise.all(
            checkQueries.flatMap((q) => [
              ...(config.enableTorrents
                ? [
                    searchKnaben(q, item, 4000).catch(() => {
                      hadError = true;
                      return [];
                    }),
                    searchTorrentsCsv(q, item, 3800).catch(() => {
                      hadError = true;
                      return [];
                    }),
                    searchSolidtorrents(q, item, 4000).catch(() => {
                      hadError = true;
                      return [];
                    }),
                    searchApibay(q, item, 4000).catch(() => {
                      hadError = true;
                      return [];
                    }),
                  ]
                : []),
              ...newznabIndexers.map((idx) =>
                searchNewznab(idx, q, item, 4000).catch(() => {
                  hadError = true;
                  return [];
                })
              ),
            ])
          );
          const flat = allBatches.flat();
          const validTorrentHashes = Array.from(
            new Set(
              flat
                .filter((h) => h.protocol === 'torrent' && h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation && h.infoHash)
                .map((h) => h.infoHash!.toLowerCase())
            )
          );
          const validUsenetHashes = Array.from(
            new Set(
              flat
                .filter((h) => h.protocol === 'usenet' && h.matchScore >= MIN_SCENE_MATCH_SCORE && !h.isCompilation && h.cacheHash)
                .map((h) => h.cacheHash!.toLowerCase())
            )
          );
          if (validTorrentHashes.length > 0 || validUsenetHashes.length > 0) {
            const [cT, cU] = await Promise.all([
              validTorrentHashes.length > 0
                ? torbox.checkTorrentCached(validTorrentHashes).catch(() => {
                    hadError = true;
                    return new Set<string>();
                  })
                : Promise.resolve(new Set<string>()),
              validUsenetHashes.length > 0
                ? torbox.checkUsenetCached(validUsenetHashes).catch(() => {
                    hadError = true;
                    return new Set<string>();
                  })
                : Promise.resolve(new Set<string>()),
            ]);
            if (validTorrentHashes.some((h) => cT.has(h)) || validUsenetHashes.some((h) => cU.has(h))) {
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
  const nextScenes: VerifiedSceneRecord[] = [];
  for (const s of library.scenes) {
    if (keptIds.has(s.id)) {
      kept++;
      nextScenes.push({
        ...s,
        streamSource: keptIds.get(s.id)!,
        matchVersion: CURRENT_MATCH_VERSION,
        verifiedAt: now,
      });
    } else if (evictedIds.has(s.id)) {
      evicted++;
      library.rejectedIds[s.id] = now;
    } else {
      nextScenes.push(s);
    }
  }

  library.scenes = nextScenes;
  if (kept > 0 || evicted > 0) {
    await saveVerifiedLibrary(kv, library);
  }

  const remainingLegacy = library.scenes.filter((s) => s.matchVersion !== CURRENT_MATCH_VERSION).length;
  return {
    checked: batch.length,
    kept,
    evicted,
    remainingLegacy,
    totalVerified: library.scenes.length,
  };
}

export async function resetRejectedScenes(kv?: KVNamespace): Promise<number> {
  if (!kv) return 0;
  const library = await loadVerifiedLibrary(kv);
  const cleared = Object.keys(library.rejectedIds).length;
  library.rejectedIds = {};
  await saveVerifiedLibrary(kv, library);
  return cleared;
}

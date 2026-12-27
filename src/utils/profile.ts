import type { NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';

const PROFILE_KEY = 'user_taste_profile_v1';
const MAX_RECENT_WATCHED = 40;
const MAX_BACKUP_QUEUE = 200;

const GENERIC_TAGS = new Set([
  'hardcore',
  'vaginal',
  'vaginal sex',
  'sex',
  'caucasian',
  'white',
  'average',
  'shaved',
  'shaved pussy',
  'trimmed',
  'trimmed pussy',
  'hairy',
  'blowjob',
  'oral',
  'handjob',
  'missionary',
  'doggy style',
  'doggystyle',
  'cowgirl',
  'reverse cowgirl',
  'cumshot',
  'facial',
  'tattoos',
  'tattoo',
  'piercing',
  'piercings',
  'fake tits',
  'indoors',
  'bedroom',
  'couch',
  'sofa',
  'bed',
  'high heels',
  'heels',
  'straight',
  'heterosexual',
  'one on one',
  '1 on 1',
]);

export interface WatchedSceneEntry extends MetaPreview {
  watchedAt: number;
}

export interface BackupQueueItem {
  id: string; // sceneId
  filename: string; // Clean Stash-ready filename: Studio - YYYY-MM-DD - Performer - Title.mp4
  protocol: 'easynews' | 'usenet' | 'torrent' | 'rd';
  url?: string;
  magnet?: string;
  releaseTitle: string;
  watchedAt: number;
}

export interface EntityWeight {
  id: string;
  name: string;
  count: number;
}

export interface WantlistEntry {
  id: string;
  kind: 'scene' | 'movie';
  title: string;
  date?: string;
  studioName?: string;
  performerNames?: string[];
  addedAt: number;
}

export interface TasteProfile {
  recentWatched: WatchedSceneEntry[];
  watchedIds: string[];
  myList?: MetaPreview[];
  hiddenIds?: string[];
  wantlist?: WantlistEntry[];
  tagWeights: Record<string, number>;
  studioWeights: Record<string, EntityWeight>;
  performerWeights: Record<string, EntityWeight>;
  backupQueue: BackupQueueItem[];
  updatedAt: number;
}

const MAX_MY_LIST = 200;
const MAX_HIDDEN_IDS = 500;
const MAX_WANTLIST = 100;
const WANTLIST_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const PROFILE_ISOLATE_TTL_MS = 30_000;
let profileIsolateCache: { kv: KVNamespace; data: TasteProfile; loadedAt: number } | null = null;

export function resetProfileCacheForTest(): void {
  profileIsolateCache = null;
}

export function emptyTasteProfile(): TasteProfile {
  return {
    recentWatched: [],
    watchedIds: [],
    myList: [],
    hiddenIds: [],
    wantlist: [],
    tagWeights: {},
    studioWeights: {},
    performerWeights: {},
    backupQueue: [],
    updatedAt: 0,
  };
}

function sanitizeFilenamePart(str: string): string {
  return str
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates a clean Stash-ready filename:
 * `Studio - YYYY-MM-DD - Performer - Title.mp4`
 */
export function buildStashFilename(item: NormalizedMediaItem, ext = '.mp4'): string {
  const studio = item.site?.name ? sanitizeFilenamePart(item.site.name) : 'Unknown Studio';
  const date = item.date?.slice(0, 10) || '0000-00-00';
  const female = item.performers.find(
    (p) => !p.gender || ['FEMALE', 'F', 'WOMAN'].includes(p.gender.trim().toUpperCase())
  );
  const performer = female?.name ? sanitizeFilenamePart(female.name) : undefined;
  const title = sanitizeFilenamePart(item.title || 'Scene').slice(0, 80);

  const parts = [studio, date, performer, title].filter(Boolean);
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  return `${parts.join(' - ')}${cleanExt}`;
}

export async function loadTasteProfile(
  kv?: KVNamespace,
  opts: { bypassCache?: boolean } = {}
): Promise<TasteProfile> {
  if (!kv) return emptyTasteProfile();
  const now = Date.now();
  if (
    !opts.bypassCache &&
    profileIsolateCache &&
    profileIsolateCache.kv === kv &&
    now - profileIsolateCache.loadedAt < PROFILE_ISOLATE_TTL_MS
  ) {
    return profileIsolateCache.data;
  }
  try {
    const raw = await kv.get(PROFILE_KEY, 'json');
    if (!raw || typeof raw !== 'object') return emptyTasteProfile();
    const obj = raw as Partial<TasteProfile>;
    const data: TasteProfile = {
      recentWatched: Array.isArray(obj.recentWatched) ? obj.recentWatched : [],
      watchedIds: Array.isArray(obj.watchedIds) ? obj.watchedIds : [],
      myList: Array.isArray(obj.myList) ? obj.myList : [],
      hiddenIds: Array.isArray(obj.hiddenIds) ? obj.hiddenIds : [],
      wantlist: Array.isArray(obj.wantlist)
        ? obj.wantlist.filter((w) => w && now - (w.addedAt || 0) <= WANTLIST_TTL_MS)
        : [],
      tagWeights: obj.tagWeights && typeof obj.tagWeights === 'object' ? obj.tagWeights : {},
      studioWeights:
        obj.studioWeights && typeof obj.studioWeights === 'object' ? obj.studioWeights : {},
      performerWeights:
        obj.performerWeights && typeof obj.performerWeights === 'object'
          ? obj.performerWeights
          : {},
      backupQueue: Array.isArray(obj.backupQueue) ? obj.backupQueue : [],
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
    };
    profileIsolateCache = { kv, data, loadedAt: now };
    return data;
  } catch {
    return emptyTasteProfile();
  }
}

export async function saveTasteProfile(
  kv: KVNamespace | undefined,
  profile: TasteProfile
): Promise<void> {
  if (!kv) return;
  try {
    const now = Date.now();
    profile.updatedAt = now;
    profile.myList = (profile.myList || []).slice(0, MAX_MY_LIST);
    profile.hiddenIds = Array.from(new Set(profile.hiddenIds || [])).slice(0, MAX_HIDDEN_IDS);
    profile.wantlist = (profile.wantlist || [])
      .filter((w) => w && now - (w.addedAt || 0) <= WANTLIST_TTL_MS)
      .slice(0, MAX_WANTLIST);
    await kv.put(PROFILE_KEY, JSON.stringify(profile));
    profileIsolateCache = { kv, data: profile, loadedAt: now };
  } catch {
    // Non-fatal: never block playback on KV write errors
  }
}

export function applyScenePlayToProfile(
  profile: TasteProfile,
  opts: {
    sceneId: string;
    preview: MetaPreview;
    item: NormalizedMediaItem;
    protocol: 'easynews' | 'usenet' | 'torrent' | 'rd';
    url?: string;
    magnet?: string;
    releaseTitle: string;
  }
): TasteProfile {
  const now = Date.now();

  // 1. Bump rewatched scene to #1 in Recently Watched (cap at 40)
  const filteredRecent = profile.recentWatched.filter((e) => e.id !== opts.sceneId);
  const recentWatched: WatchedSceneEntry[] = [
    { ...opts.preview, watchedAt: now },
    ...filteredRecent,
  ].slice(0, MAX_RECENT_WATCHED);

  // 2. Track watched IDs (cap at 500)
  const watchedIds = [opts.sceneId, ...profile.watchedIds.filter((x) => x !== opts.sceneId)].slice(
    0,
    500
  );

  // 3. Increment meaningful tag weights (strictly drives Recommended For You)
  const tagWeights: Record<string, number> = { ...profile.tagWeights };
  for (const rawTag of opts.item.tags || []) {
    const tag = rawTag.trim();
    if (!tag || tag.length < 2) continue;
    if (GENERIC_TAGS.has(tag.toLowerCase())) continue;
    tagWeights[tag] = (tagWeights[tag] || 0) + 1;
  }

  // 3b. Increment watched studio weight (StashDB studios)
  const studioWeights: Record<string, EntityWeight> = { ...profile.studioWeights };
  if (opts.item.site?.id && opts.item.site.source === 'stash') {
    const prev = studioWeights[opts.item.site.id];
    studioWeights[opts.item.site.id] = {
      id: opts.item.site.id,
      name: opts.item.site.name,
      count: (prev?.count || 0) + 1,
    };
  }

  // 3c. Increment watched female performer weights (StashDB performers)
  const performerWeights: Record<string, EntityWeight> = { ...profile.performerWeights };
  for (const p of opts.item.performers || []) {
    if (p.source !== 'stash' || !p.id) continue;
    if (p.gender && !['FEMALE', 'F', 'WOMAN'].includes(p.gender.trim().toUpperCase())) continue;
    const prev = performerWeights[p.id];
    performerWeights[p.id] = {
      id: p.id,
      name: p.name,
      count: (prev?.count || 0) + 1,
    };
  }

  // 4. Add exact played stream to private Backup Queue with Stash-ready filename
  const ext = /\.mkv\b/i.test(opts.releaseTitle) ? '.mkv' : '.mp4';
  const backupEntry: BackupQueueItem = {
    id: opts.sceneId,
    filename: buildStashFilename(opts.item, ext),
    protocol: opts.protocol,
    url: opts.url,
    magnet: opts.magnet,
    releaseTitle: opts.releaseTitle,
    watchedAt: now,
  };
  const backupQueue = [
    backupEntry,
    ...profile.backupQueue.filter((b) => b.id !== opts.sceneId),
  ].slice(0, MAX_BACKUP_QUEUE);

  return {
    recentWatched,
    watchedIds,
    myList: profile.myList || [],
    hiddenIds: profile.hiddenIds || [],
    wantlist: (profile.wantlist || []).filter((w) => w.id !== opts.sceneId),
    tagWeights,
    studioWeights,
    performerWeights,
    backupQueue,
    updatedAt: now,
  };
}

export async function recordScenePlay(
  kv: KVNamespace | undefined,
  opts: {
    sceneId: string;
    preview: MetaPreview;
    item: NormalizedMediaItem;
    protocol: 'easynews' | 'usenet' | 'torrent' | 'rd';
    url?: string;
    magnet?: string;
    releaseTitle: string;
  }
): Promise<void> {
  if (!kv) return;
  const current = await loadTasteProfile(kv);
  const updated = applyScenePlayToProfile(current, opts);
  await saveTasteProfile(kv, updated);
}

export function getTopPreferenceTags(profile: TasteProfile, limit = 5): string[] {
  return Object.entries(profile.tagWeights)
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([tag]) => tag);
}

export function getTopWatchedStudioIds(profile: TasteProfile, limit = 3): string[] {
  return Object.values(profile.studioWeights || {})
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((s) => s.id);
}

export function getTopWatchedPerformerIds(profile: TasteProfile, limit = 3): string[] {
  return Object.values(profile.performerWeights || {})
    .filter((p) => p.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((p) => p.id);
}

export async function ackBackupQueueItems(
  kv: KVNamespace | undefined,
  ids: string[]
): Promise<{ remaining: number }> {
  if (!kv || ids.length === 0) {
    const cur = await loadTasteProfile(kv);
    return { remaining: cur.backupQueue.length };
  }
  const idSet = new Set(ids);
  const profile = await loadTasteProfile(kv);
  profile.backupQueue = profile.backupQueue.filter((b) => !idSet.has(b.id));
  await saveTasteProfile(kv, profile);
  return { remaining: profile.backupQueue.length };
}

export async function addToMyList(
  kv: KVNamespace | undefined,
  item: MetaPreview
): Promise<MetaPreview[]> {
  if (!kv || !item?.id) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  profile.myList = [item, ...(profile.myList || []).filter((m) => m.id !== item.id)].slice(
    0,
    MAX_MY_LIST
  );
  profile.hiddenIds = (profile.hiddenIds || []).filter((h) => h !== item.id);
  await saveTasteProfile(kv, profile);
  return profile.myList;
}

export async function removeFromMyList(
  kv: KVNamespace | undefined,
  id: string
): Promise<MetaPreview[]> {
  if (!kv || !id) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  profile.myList = (profile.myList || []).filter((m) => m.id !== id);
  await saveTasteProfile(kv, profile);
  return profile.myList;
}

export async function hideMediaId(
  kv: KVNamespace | undefined,
  id: string
): Promise<string[]> {
  if (!kv || !id) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  profile.hiddenIds = [id, ...(profile.hiddenIds || []).filter((h) => h !== id)].slice(
    0,
    MAX_HIDDEN_IDS
  );
  profile.myList = (profile.myList || []).filter((m) => m.id !== id);
  await saveTasteProfile(kv, profile);
  return profile.hiddenIds;
}

export async function unhideMediaId(
  kv: KVNamespace | undefined,
  id: string
): Promise<string[]> {
  if (!kv || !id) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  profile.hiddenIds = (profile.hiddenIds || []).filter((h) => h !== id);
  await saveTasteProfile(kv, profile);
  return profile.hiddenIds;
}

export async function addToWantlist(
  kv: KVNamespace | undefined,
  entry: Omit<WantlistEntry, 'addedAt'>
): Promise<WantlistEntry[]> {
  if (!kv || !entry?.id || !entry?.title) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  const now = Date.now();
  profile.wantlist = [
    { ...entry, addedAt: now },
    ...(profile.wantlist || []).filter((w) => w.id !== entry.id),
  ].slice(0, MAX_WANTLIST);
  await saveTasteProfile(kv, profile);
  return profile.wantlist;
}

export async function removeFromWantlist(
  kv: KVNamespace | undefined,
  id: string
): Promise<WantlistEntry[]> {
  if (!kv || !id) return [];
  const profile = await loadTasteProfile(kv, { bypassCache: true });
  profile.wantlist = (profile.wantlist || []).filter((w) => w.id !== id);
  await saveTasteProfile(kv, profile);
  return profile.wantlist;
}


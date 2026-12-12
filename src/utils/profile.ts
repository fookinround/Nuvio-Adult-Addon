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

export interface TasteProfile {
  recentWatched: WatchedSceneEntry[];
  watchedIds: string[];
  tagWeights: Record<string, number>;
  studioWeights: Record<string, EntityWeight>;
  performerWeights: Record<string, EntityWeight>;
  backupQueue: BackupQueueItem[];
  updatedAt: number;
}

export function emptyTasteProfile(): TasteProfile {
  return {
    recentWatched: [],
    watchedIds: [],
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

export async function loadTasteProfile(kv?: KVNamespace): Promise<TasteProfile> {
  if (!kv) return emptyTasteProfile();
  try {
    const raw = await kv.get(PROFILE_KEY, 'json');
    if (!raw || typeof raw !== 'object') return emptyTasteProfile();
    const obj = raw as Partial<TasteProfile>;
    return {
      recentWatched: Array.isArray(obj.recentWatched) ? obj.recentWatched : [],
      watchedIds: Array.isArray(obj.watchedIds) ? obj.watchedIds : [],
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
    profile.updatedAt = Date.now();
    await kv.put(PROFILE_KEY, JSON.stringify(profile));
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

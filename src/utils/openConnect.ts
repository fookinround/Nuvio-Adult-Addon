import {
  isDownloadFailed,
  isDownloadReady,
  pickMainVideoFile,
  TorBoxClient,
  TorBoxUsenetError,
} from '../debrid/torbox';
import { getConfiguredNewznabIndexers, searchNewznab } from '../indexers/newznab';
import {
  buildSearchQueryWaves,
  MIN_MOVIE_MATCH_SCORE,
  MIN_SCENE_MATCH_SCORE,
} from '../indexers/queryBuilder';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';
import {
  loadVerifiedLibrary,
  MAX_ACTIVE_TORBOX_SLOTS,
  saveVerifiedLibrary,
  selectLatestReleasesFromLibrary,
} from './library';
import {
  loadVerifiedMovies,
  saveVerifiedMovies,
  selectLatestStudioMovies,
} from './moviesLibrary';
import {
  loadPlayableIndex,
  probeMp4FastStart,
  savePlayableIndex,
} from './playableIndex';
import { loadTasteProfile } from './profile';

export interface OpenConnectResult {
  checked: number;
  upgraded: number;
  queuedTitle?: string;
  indexerUsed?: string;
  torboxId?: number;
  error?: string;
}

export interface CloudRetentionResult {
  scanned: number;
  deletedFailed: number;
  deletedStale: number;
  protectedCount: number;
  keptTotal: number;
}

const STALE_CLOUD_AGE_MS = 25 * 24 * 60 * 60 * 1000; // 25 days
const PRUNE_THRESHOLD = 150;

/**
 * Home-Row "Open Connect" Pre-Warmer:
 * Checks the top front-page items sitting on Home rows (Latest Releases + Latest from My 8 Studios)
 * and silently upgrades Easynews-only items into TorBox Pro Cloud via Usenet (max 1/run, 6/10 slots).
 */
export async function runOpenConnectPrewarm(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxUpgrades?: number } = {}
): Promise<OpenConnectResult> {
  const maxUpgrades = opts.maxUpgrades ?? 1;
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const indexers = getConfiguredNewznabIndexers(config);

  if (!kv || !torbox.isConfigured || indexers.length === 0) {
    return {
      checked: 0,
      upgraded: 0,
      error: !kv
        ? 'kv_unavailable'
        : !torbox.isConfigured
          ? 'torbox_unconfigured'
          : 'no_newznab_indexers',
    };
  }

  const [sceneLib, moviesLib, usenetList, torrentList] = await Promise.all([
    loadVerifiedLibrary(kv),
    loadVerifiedMovies(kv),
    torbox.getUsenetList(true).catch(() => []),
    torbox.getTorrentList(true).catch(() => []),
  ]);

  const activeDownloads =
    usenetList.filter((u) => !isDownloadReady(u) && !isDownloadFailed(u)).length +
    torrentList.filter((t) => !isDownloadReady(t) && !isDownloadFailed(t)).length;

  if (activeDownloads >= MAX_ACTIVE_TORBOX_SLOTS) {
    return { checked: 0, upgraded: 0, error: 'slots_full' };
  }

  const pendingIds = new Set([
    ...sceneLib.pendingCache.map((p) => p.sceneId),
    ...moviesLib.pendingCache.map((p) => p.id),
  ]);

  const topScenePreviews = selectLatestReleasesFromLibrary(sceneLib, 1, 15);
  const topMoviePreviews = selectLatestStudioMovies(moviesLib, 1, 10);
  const sceneMap = new Map(sceneLib.scenes.map((s) => [s.id, s]));
  const movieMap = new Map(moviesLib.movies.map((m) => [m.id, m]));

  const targets: Array<{
    kind: 'scene' | 'movie';
    id: string;
    item: NormalizedMediaItem;
    minScore: number;
  }> = [];

  for (const prev of topScenePreviews) {
    const rec = sceneMap.get(prev.id);
    if (!rec || rec.streamSource === 'torbox' || pendingIds.has(rec.id)) continue;
    targets.push({
      kind: 'scene',
      id: rec.id,
      minScore: MIN_SCENE_MATCH_SCORE,
      item: {
        id: rec.rawId,
        source: rec.id.startsWith('tpdb:') ? 'tpdb' : 'stash',
        kind: 'scene',
        title: rec.preview.name,
        date: rec.date,
        site: rec.studioName ? { id: rec.studioId || '', source: 'stash', name: rec.studioName } : undefined,
        performers: (rec.performerNames || []).map((name, i) => ({
          id: rec.performerIds?.[i] || String(i),
          source: 'stash',
          name,
          gender: 'FEMALE',
        })),
        tags: rec.tags || [],
      },
    });
  }

  for (const prev of topMoviePreviews) {
    const rec = movieMap.get(prev.id);
    if (!rec || rec.streamSource === 'torbox' || pendingIds.has(rec.id)) continue;
    targets.push({
      kind: 'movie',
      id: rec.id,
      minScore: MIN_MOVIE_MATCH_SCORE,
      item: {
        id: rec.id.split(':').slice(2).join(':'),
        source: 'tpdb',
        kind: 'movie',
        title: rec.preview.name,
        date: rec.date,
        site: rec.studioName ? { id: '', source: 'tpdb', name: rec.studioName } : undefined,
        performers: [],
        tags: rec.tags || [],
      },
    });
  }

  let checked = 0;
  let upgraded = 0;
  const now = Date.now();

  for (const target of targets.slice(0, 6)) {
    if (upgraded >= maxUpgrades) break;
    checked++;
    const { wave1 } = buildSearchQueryWaves(target.item);
    const query = wave1[0];
    if (!query) continue;

    const batches = await Promise.all(
      indexers.map((idx) => searchNewznab(idx, query, target.item, 4200).catch(() => []))
    );
    const hits = batches
      .flat()
      .filter((h) => h.matchScore >= target.minScore && !h.isCompilation && Boolean(h.downloadUrl))
      .sort((a, b) => {
        const a1080 = a.resolution === '1080p' && a.container === 'mp4' ? 1 : 0;
        const b1080 = b.resolution === '1080p' && b.container === 'mp4' ? 1 : 0;
        return b1080 - a1080 || b.matchScore - a.matchScore;
      });

    const best = hits[0];
    if (!best?.downloadUrl) continue;

    try {
      const torboxId = await torbox.createUsenetDownload(best.downloadUrl, best.title);
      if (target.kind === 'scene') {
        const rec = sceneMap.get(target.id);
        if (rec) {
          sceneLib.pendingCache.push({
            sceneId: target.id,
            protocol: 'usenet',
            torboxId,
            record: { ...rec, streamSource: 'torbox', verifiedAt: now },
            queuedAt: now,
          });
          await saveVerifiedLibrary(kv, sceneLib);
        }
      } else {
        const rec = movieMap.get(target.id);
        if (rec) {
          moviesLib.pendingCache.push({
            id: target.id,
            preview: rec.preview,
            date: rec.date,
            studioName: rec.studioName,
            isFavoriteStudio: rec.isFavoriteStudio,
            tags: rec.tags,
            protocol: 'usenet',
            externalId: String(torboxId),
            queuedAt: now,
          });
          await saveVerifiedMovies(kv, moviesLib);
        }
      }

      // Opportunistically probe Fast-Start if download finished instantly (cached on Usenet)
      const dl = await torbox.getUsenetById(torboxId, true).catch(() => null);
      if (dl && isDownloadReady(dl)) {
        const file = pickMainVideoFile(dl.files);
        if (file) {
          const cdnUrl = await torbox.requestDirectRedirectUrl('usenet', torboxId, file.id).catch(() => '');
          const moovFastStart = cdnUrl ? await probeMp4FastStart(cdnUrl) : undefined;
          const idxStore = await loadPlayableIndex(kv, { bypassCache: true });
          idxStore.entries[target.id] = [
            {
              protocol: 'usenet',
              indexer: best.indexer,
              title: best.title,
              resolution: best.resolution,
              codec: best.codec,
              container: best.container,
              sizeBytes: best.sizeBytes,
              matchScore: best.matchScore,
              cached: true,
              fromMyCloud: true,
              torboxId,
              fileId: file.id,
              moovFastStart,
              verifiedAt: now,
            },
          ];
          await savePlayableIndex(kv, idxStore);
        }
      }

      upgraded++;
      return {
        checked,
        upgraded,
        queuedTitle: best.title,
        indexerUsed: best.indexer,
        torboxId,
      };
    } catch (err) {
      if (err instanceof TorBoxUsenetError && err.isPlanOrQuotaError) {
        return { checked, upgraded, error: err.message };
      }
    }
  }

  return { checked, upgraded };
}

/**
 * Daily TorBox Cloud Retention Guard:
 * - Protects all items in ❤️ My List (and Recently Watched).
 * - Deletes failed downloads immediately.
 * - When total cloud items exceed 150, deletes unwatched, unstarred items older than 25 days.
 */
export async function runDailyCloudRetention(
  config: ResolvedConfig,
  kv: KVNamespace | undefined
): Promise<CloudRetentionResult> {
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  if (!kv || !torbox.isConfigured) {
    return { scanned: 0, deletedFailed: 0, deletedStale: 0, protectedCount: 0, keptTotal: 0 };
  }

  const [profile, usenetList, torrentList] = await Promise.all([
    loadTasteProfile(kv),
    torbox.getUsenetList(true).catch(() => []),
    torbox.getTorrentList(true).catch(() => []),
  ]);

  const protectedTitles = [
    ...(profile.myList || []).map((m) => (m.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')),
    ...(profile.recentWatched || []).slice(0, 20).map((m) => (m.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')),
  ].filter((s) => s.length >= 6);

  const isProtected = (name?: string) => {
    const clean = (name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    return clean.length >= 6 && protectedTitles.some((p) => clean.includes(p.slice(0, 14)));
  };

  let deletedFailed = 0;
  let deletedStale = 0;
  let protectedCount = 0;
  const now = Date.now();
  const totalCount = usenetList.length + torrentList.length;

  for (const item of usenetList) {
    if (isDownloadFailed(item)) {
      await torbox.deleteUsenetDownload(item.id);
      deletedFailed++;
      continue;
    }
    if (isProtected(item.name)) {
      protectedCount++;
      continue;
    }
    const ts = item.updated_at || item.created_at;
    const ageMs = ts ? now - Date.parse(ts) : 0;
    if (totalCount > PRUNE_THRESHOLD && ageMs > STALE_CLOUD_AGE_MS) {
      await torbox.deleteUsenetDownload(item.id);
      deletedStale++;
    }
  }

  for (const item of torrentList) {
    if (isDownloadFailed(item)) {
      await torbox.deleteTorrent(item.id);
      deletedFailed++;
      continue;
    }
    if (isProtected(item.name)) {
      protectedCount++;
      continue;
    }
    const ts = item.updated_at || item.created_at;
    const ageMs = ts ? now - Date.parse(ts) : 0;
    if (totalCount > PRUNE_THRESHOLD && ageMs > STALE_CLOUD_AGE_MS) {
      await torbox.deleteTorrent(item.id);
      deletedStale++;
    }
  }

  return {
    scanned: totalCount,
    deletedFailed,
    deletedStale,
    protectedCount,
    keptTotal: Math.max(0, totalCount - deletedFailed - deletedStale),
  };
}

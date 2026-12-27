import {
  isDownloadFailed,
  isDownloadReady,
  TorBoxClient,
  TorBoxUsenetError,
} from '../debrid/torbox';
import { fetchLatestNewznabFeed, getConfiguredNewznabIndexers } from '../indexers/newznab';
import {
  getMinMatchScore,
  parseReleaseInfo,
  scoreCandidate,
} from '../indexers/queryBuilder';
import {
  hasBlockedYouthTag,
  hasStrictAllowedTag,
  isAllowedMediaItem,
} from '../providers/filters';
import {
  buildAddonId,
  mediaItemToMetaPreview,
  normalizeMovieTitleKey,
  normalizeSceneDedupKey,
} from '../providers/metadata';
import { StashDbClient } from '../providers/stashdb';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';
import {
  DEFAULT_DAILY_AUTOCACHE_LIMIT,
  getDailyCacheCount,
  getDailyDiscoveryCount,
  hasMatchingTorboxDownload,
  loadVerifiedLibrary,
  MAX_ACTIVE_TORBOX_SLOTS,
  saveVerifiedLibrary,
  type VerifiedSceneRecord,
} from './library';
import {
  hasMatchingTorboxMovieDownload,
  isFavoriteMovieStudio,
  isMatureFullMovie,
  loadVerifiedMovies,
  saveVerifiedMovies,
} from './moviesLibrary';
import { loadTasteProfile, removeFromWantlist } from './profile';

const RADAR_QUERIES = [
  'Mature',
  'MILF',
  'Granny',
  'Cougar',
  'Older',
  'Busty',
  'BBW',
  'MatureNL',
  'Scoreland',
  'PornMegaLoad',
  '',
];

const MIN_RADAR_BYTES = 150 * 1024 * 1024; // 150 MB floor
const MIN_FULL_MOVIE_BYTES = 0.8 * 1024 ** 3;
const MAX_MOVIE_DAILY_DISCOVERY = 30;

export interface ParsedUsenetLookup {
  studio?: string;
  date?: string;
  cleanSearchQuery: string;
  likelyMovie: boolean;
}

export interface UsenetRadarResult {
  scanned: number;
  matched: number;
  queued: number;
  skippedYouthOrJunk: number;
  indexerUsed: string;
  queryUsed: string;
  error?: string;
}

/**
 * Parses a raw Usenet release title (e.g. "MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4-P2P"
 * or "MILF.Jugs.16.2025.XXX.1080p.WEB-DL") into a clean TPDB/StashDB search query.
 */
export function parseUsenetReleaseForLookup(rawTitle: string): ParsedUsenetLookup {
  const trimmed = rawTitle.trim();
  let date: string | undefined;
  let studio: string | undefined;

  // Match YY.MM.DD or YYYY.MM.DD (scene format)
  const ymd = trimmed.match(/(?:^|[.\-\s_])(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2})(?:$|[.\-\s_])/);
  if (ymd) {
    let year = Number.parseInt(ymd[1], 10);
    const month = Number.parseInt(ymd[2], 10);
    const day = Number.parseInt(ymd[3], 10);
    if (year < 100) year += 2000;
    if (year >= 1995 && year <= 2035 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const prefix = trimmed.slice(0, ymd.index ?? 0).replace(/[\[\]()]/g, '').replace(/[._-]+/g, ' ').trim();
      if (prefix && prefix.split(/\s+/).length <= 3 && prefix.length >= 3) {
        studio = prefix;
      }
    }
  }

  // Match DD.MM.YYYY
  if (!date) {
    const dmy = trimmed.match(/(?:^|[.\-\s_])(\d{2})[.\-\s_](\d{2})[.\-\s_](20\d{2})(?:$|[.\-\s_])/);
    if (dmy) {
      const day = Number.parseInt(dmy[1], 10);
      const month = Number.parseInt(dmy[2], 10);
      const year = Number.parseInt(dmy[3], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }

  const withoutDates = trimmed
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b\d{2,4}[.\-\s_]\d{2}[.\-\s_]\d{2,4}\b/g, ' ')
    .replace(
      /\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|AVI|WMV|HEVC|x264|x265|H\.?264|H\.?265|WEB[\s._-]*DL|WEBRip|DVDRip|DVDR|BDRip|XviD|FullHD|Split[\s._-]*Scenes?|P2P|WRB|KTR|XC|XVX|REQ|RQ)\b.*/i,
      ' '
    )
    .replace(/\b(199\d|20[0-3]\d)\b/g, ' ')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // For date-stamped scenes, drop leading studio prefix so search hits performer/title
  let cleanSearchQuery = withoutDates;
  if (date && studio && cleanSearchQuery.toLowerCase().startsWith(studio.toLowerCase())) {
    const stripped = cleanSearchQuery.slice(studio.length).trim();
    if (stripped.length >= 4) cleanSearchQuery = stripped;
  }

  cleanSearchQuery = cleanSearchQuery.split(/\s+/).slice(0, 6).join(' ').trim();
  const hasDvdSignal = /\b(dvd|dvdr|dvdrip|bdrip|vol\.?|volume|full\s*movie)\b/i.test(rawTitle);
  const likelyMovie = !date || hasDvdSignal;

  return {
    studio,
    date,
    cleanSearchQuery,
    likelyMovie,
  };
}

function toSceneRecordFromRadar(item: NormalizedMediaItem): VerifiedSceneRecord {
  const rawPreview = mediaItemToMetaPreview(item);
  return {
    id: buildAddonId(item.source, item.kind, item.id),
    rawId: item.id,
    preview: { ...rawPreview, type: 'series', posterShape: 'landscape' },
    studioId: item.site?.id,
    studioName: item.site?.name,
    performerIds: item.performers.map((p) => p.id),
    performerNames: item.performers.map((p) => p.name),
    tags: item.tags.map((t) => t.toLowerCase()),
    date: item.date,
    durationSeconds: item.durationSeconds,
    popularityScore: 60,
    isFavoritePerformer: false,
    streamSource: 'torbox',
    verifiedAt: Date.now(),
    matchVersion: 2,
  };
}

/**
 * Reverse Usenet Discovery Radar (Track A):
 * Polls fresh XXX uploads from configured Newznab indexers (NZBFinder + NinjaCentral),
 * blocks VR/compilations/<150MB/youth crossovers, resolves matching TPDB/StashDB metadata
 * with strict Mature/Busty tag verification, and queues newly discovered releases into TorBox Pro.
 */
export async function runUsenetDiscoveryRadar(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxQueues?: number; indexerName?: string; query?: string } = {}
): Promise<UsenetRadarResult> {
  const maxQueues = opts.maxQueues ?? 1;
  const indexers = getConfiguredNewznabIndexers(config);
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);

  if (!kv || !torbox.isConfigured || indexers.length === 0) {
    return {
      scanned: 0,
      matched: 0,
      queued: 0,
      skippedYouthOrJunk: 0,
      indexerUsed: '',
      queryUsed: '',
      error: !kv
        ? 'kv_unavailable'
        : !torbox.isConfigured
          ? 'torbox_unconfigured'
          : 'no_newznab_indexers',
    };
  }

  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const radarTick = Math.floor(now / (15 * 60_000));
  const startIdx = radarTick % indexers.length;
  const indexerCandidates = opts.indexerName
    ? [indexers.find((i) => i.name.toLowerCase() === opts.indexerName!.toLowerCase()) || indexers[0]]
    : [...indexers.slice(startIdx), ...indexers.slice(0, startIdx)];
  const queryUsed =
    opts.query !== undefined ? opts.query : RADAR_QUERIES[radarTick % RADAR_QUERIES.length];

  const [sceneLib, moviesLib, usenetList, torrentList, profile] = await Promise.all([
    loadVerifiedLibrary(kv),
    loadVerifiedMovies(kv),
    torbox.getUsenetList(true).catch(() => []),
    torbox.getTorrentList(true).catch(() => []),
    loadTasteProfile(kv),
  ]);

  let pickedIndexer = indexerCandidates[0];
  let feedItems: Awaited<ReturnType<typeof fetchLatestNewznabFeed>> = [];
  for (const cand of indexerCandidates) {
    pickedIndexer = cand;
    feedItems = await fetchLatestNewznabFeed(cand, {
      query: queryUsed || undefined,
      categories: cand.categories || '6000',
      limit: 35,
      timeoutMs: 6000,
    });
    if (feedItems.length > 0) break;
  }

  const readyCloud = [
    ...usenetList.filter(isDownloadReady),
    ...torrentList.filter(isDownloadReady),
  ];
  const activeOrReadyNames = new Set(
    [...usenetList, ...torrentList]
      .filter((d) => !isDownloadFailed(d))
      .map((d) => (d.name || '').toLowerCase().trim())
      .filter(Boolean)
  );

  let activeDownloads =
    usenetList.filter((u) => !isDownloadReady(u) && !isDownloadFailed(u)).length +
    torrentList.filter((t) => !isDownloadReady(t) && !isDownloadFailed(t)).length;

  // Priority Pass: check incoming uploads against user's Wantlist FIRST!
  let wantlistMatched = 0;
  let wantlistQueued = 0;
  const wantlist = profile.wantlist || [];
  if (wantlist.length > 0 && feedItems.length > 0 && activeDownloads < MAX_ACTIVE_TORBOX_SLOTS) {
    for (const feed of feedItems) {
      if (wantlistQueued >= maxQueues || activeDownloads >= MAX_ACTIVE_TORBOX_SLOTS) break;
      const info = parseReleaseInfo(feed.title);
      if (info.isJunk || info.isCompilation || hasBlockedYouthTag(feed.title)) continue;
      const feedKey = feed.title.toLowerCase().trim();
      if (activeOrReadyNames.has(feedKey)) continue;

      const hit = wantlist.find((w) => {
        const synthetic: NormalizedMediaItem = {
          id: w.id,
          source: w.id.startsWith('tpdb:') ? 'tpdb' : 'stash',
          kind: w.kind,
          title: w.title,
          date: w.date,
          site: w.studioName ? { id: '', source: 'stash', name: w.studioName } : undefined,
          performers: (w.performerNames || []).map((name, i) => ({
            id: String(i),
            source: 'stash',
            name,
            gender: 'FEMALE',
          })),
          tags: [],
        };
        if (w.kind === 'movie' && feed.sizeBytes > 0 && feed.sizeBytes < MIN_FULL_MOVIE_BYTES) {
          return false;
        }
        return scoreCandidate(feed.title, synthetic) >= getMinMatchScore(synthetic);
      });

      if (hit) {
        wantlistMatched++;
        try {
          await torbox.createUsenetDownload(feed.downloadUrl, feed.title);
          activeOrReadyNames.add(feedKey);
          activeDownloads++;
          wantlistQueued++;
          await removeFromWantlist(kv, hit.id);
        } catch (err) {
          if (err instanceof TorBoxUsenetError && err.isPlanOrQuotaError) break;
        }
      }
    }
  }

  const sceneDiscoveryBudget = Math.max(1, Math.floor(DEFAULT_DAILY_AUTOCACHE_LIMIT * 0.3));
  if (moviesLib.dailyCacheDate !== today) {
    moviesLib.dailyCacheDate = today;
    moviesLib.dailyCacheCount = 0;
    moviesLib.dailyDiscoveryCacheCount = 0;
  }

  const existingSceneIds = new Set([
    ...sceneLib.scenes.map((s) => s.id),
    ...sceneLib.pendingCache.map((p) => p.sceneId),
  ]);
  const existingSceneTitles = new Set(
    sceneLib.scenes.map((s) => normalizeSceneDedupKey(s.preview.name)).filter((k) => k.length >= 6)
  );
  const existingMovieIds = new Set([
    ...moviesLib.movies.map((m) => m.id),
    ...moviesLib.pendingCache.map((p) => p.id),
  ]);
  const existingMovieTitles = new Set(
    moviesLib.movies.map((m) => normalizeMovieTitleKey(m.preview.name)).filter((k) => k.length >= 5)
  );

  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  const stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);

  let skippedYouthOrJunk = 0;
  const candidates: Array<{
    feed: (typeof feedItems)[number];
    parsed: ParsedUsenetLookup;
  }> = [];

  for (const item of feedItems) {
    const info = parseReleaseInfo(item.title);
    if (
      info.isJunk ||
      info.isCompilation ||
      (item.sizeBytes > 0 && item.sizeBytes < MIN_RADAR_BYTES) ||
      hasBlockedYouthTag(item.title)
    ) {
      skippedYouthOrJunk++;
      continue;
    }
    const parsed = parseUsenetReleaseForLookup(item.title);
    if (parsed.cleanSearchQuery.length < 4) {
      skippedYouthOrJunk++;
      continue;
    }
    candidates.push({ feed: item, parsed });
  }

  let matched = 0;
  let queued = 0;
  let sceneDirty = false;
  let movieDirty = false;

  for (const { feed, parsed } of candidates.slice(0, 6)) {
    const isLikelyFullMovie = parsed.likelyMovie && feed.sizeBytes >= MIN_FULL_MOVIE_BYTES;
    const feedTitleKey = feed.title.toLowerCase().trim();

    if (isLikelyFullMovie && tpdb.isConfigured) {
      const movieHits = await tpdb
        .listMovies({ q: parsed.cleanSearchQuery, perPage: 5 })
        .catch(() => []);
      const match = movieHits.find((m) => {
        if (!m.poster || !isMatureFullMovie(m)) return false;
        const addonId = buildAddonId(m.source, m.kind, m.id);
        const key = normalizeMovieTitleKey(m.title);
        if (existingMovieIds.has(addonId) || moviesLib.rejectedIds[addonId]) return false;
        if (key.length >= 5 && existingMovieTitles.has(key)) return false;
        return scoreCandidate(feed.title, m) >= getMinMatchScore(m);
      });

      if (match) {
        matched++;
        const addonId = buildAddonId(match.source, match.kind, match.id);
        const key = normalizeMovieTitleKey(match.title);
        if (hasMatchingTorboxMovieDownload(readyCloud, match)) {
          moviesLib.movies.push({
            id: addonId,
            preview: mediaItemToMetaPreview(match),
            date: match.date,
            studioName: match.site?.name,
            isFavoriteStudio: isFavoriteMovieStudio(match),
            tags: match.tags,
            streamSource: 'torbox',
            verifiedAt: now,
            matchVersion: 2,
          });
          existingMovieIds.add(addonId);
          if (key.length >= 5) existingMovieTitles.add(key);
          movieDirty = true;
          continue;
        }
        const canQueueMovie =
          !activeOrReadyNames.has(feedTitleKey) &&
          queued < maxQueues &&
          activeDownloads < MAX_ACTIVE_TORBOX_SLOTS &&
          moviesLib.dailyCacheCount < 100 &&
          (moviesLib.dailyDiscoveryCacheCount ?? 0) < MAX_MOVIE_DAILY_DISCOVERY;
        if (canQueueMovie) {
          try {
            const torboxId = await torbox.createUsenetDownload(feed.downloadUrl, feed.title);
            moviesLib.pendingCache.push({
              id: addonId,
              preview: mediaItemToMetaPreview(match),
              date: match.date,
              studioName: match.site?.name,
              isFavoriteStudio: isFavoriteMovieStudio(match),
              tags: match.tags,
              protocol: 'usenet',
              externalId: String(torboxId),
              queuedAt: now,
            });
            moviesLib.dailyCacheCount++;
            moviesLib.dailyDiscoveryCacheCount = (moviesLib.dailyDiscoveryCacheCount ?? 0) + 1;
            existingMovieIds.add(addonId);
            if (key.length >= 5) existingMovieTitles.add(key);
            activeOrReadyNames.add(feedTitleKey);
            movieDirty = true;
            activeDownloads++;
            queued++;
          } catch (err) {
            if (err instanceof TorBoxUsenetError && err.isPlanOrQuotaError) break;
          }
        }
        continue;
      }
    }

    // Scene metadata resolution (StashDB first, then TPDB)
    let sceneHits: NormalizedMediaItem[] = [];
    if (stash.isConfigured) {
      sceneHits = await stash
        .listScenes({ q: parsed.cleanSearchQuery, perPage: 5 })
        .catch(() => []);
    }
    if (sceneHits.length === 0 && tpdb.isConfigured) {
      sceneHits = await tpdb
        .listScenes({ q: parsed.cleanSearchQuery, perPage: 5 })
        .catch(() => []);
    }

    const sceneMatch = sceneHits.find((s) => {
      if (!isAllowedMediaItem(s, config.contentFilter, { minYear: 2012 })) return false;
      const tagHay = [s.title, s.description || '', s.site?.name || '', ...s.tags].join(' ');
      if (!hasStrictAllowedTag(tagHay) || hasBlockedYouthTag(tagHay)) return false;
      const addonId = buildAddonId(s.source, s.kind, s.id);
      const tKey = normalizeSceneDedupKey(s.title);
      if (existingSceneIds.has(addonId) || sceneLib.rejectedIds[addonId]) return false;
      if (tKey.length >= 6 && existingSceneTitles.has(tKey)) return false;
      return scoreCandidate(feed.title, s) >= getMinMatchScore(s);
    });

    if (sceneMatch) {
      matched++;
      const addonId = buildAddonId(sceneMatch.source, sceneMatch.kind, sceneMatch.id);
      const tKey = normalizeSceneDedupKey(sceneMatch.title);
      if (hasMatchingTorboxDownload(readyCloud, sceneMatch)) {
        sceneLib.scenes.push(toSceneRecordFromRadar(sceneMatch));
        existingSceneIds.add(addonId);
        if (tKey.length >= 6) existingSceneTitles.add(tKey);
        sceneDirty = true;
        continue;
      }
      const canQueueScene =
        !activeOrReadyNames.has(feedTitleKey) &&
        queued < maxQueues &&
        activeDownloads < MAX_ACTIVE_TORBOX_SLOTS &&
        getDailyCacheCount(sceneLib, today) < DEFAULT_DAILY_AUTOCACHE_LIMIT &&
        getDailyDiscoveryCount(sceneLib, today) < sceneDiscoveryBudget;
      if (canQueueScene) {
        try {
          const torboxId = await torbox.createUsenetDownload(feed.downloadUrl, feed.title);
          sceneLib.pendingCache.push({
            sceneId: addonId,
            protocol: 'usenet',
            torboxId,
            record: toSceneRecordFromRadar(sceneMatch),
            queuedAt: now,
          });
          sceneLib.dailyCacheCount = {
            date: today,
            count: getDailyCacheCount(sceneLib, today) + 1,
          };
          sceneLib.dailyDiscoveryCount = {
            date: today,
            count: getDailyDiscoveryCount(sceneLib, today) + 1,
          };
          existingSceneIds.add(addonId);
          if (tKey.length >= 6) existingSceneTitles.add(tKey);
          activeOrReadyNames.add(feedTitleKey);
          sceneDirty = true;
          activeDownloads++;
          queued++;
        } catch (err) {
          if (err instanceof TorBoxUsenetError && err.isPlanOrQuotaError) break;
        }
      }
    }
  }

  await Promise.all([
    sceneDirty ? saveVerifiedLibrary(kv, sceneLib) : Promise.resolve(),
    movieDirty ? saveVerifiedMovies(kv, moviesLib) : Promise.resolve(),
  ]);

  return {
    scanned: feedItems.length,
    matched: matched + wantlistMatched,
    queued: queued + wantlistQueued,
    skippedYouthOrJunk,
    indexerUsed: pickedIndexer.name,
    queryUsed,
  };
}

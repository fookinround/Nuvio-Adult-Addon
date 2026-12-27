import { RealDebridClient } from '../debrid/realdebrid';
import {
  pickMainVideoFile,
  TorBoxClient,
  type TorBoxCloudItem,
} from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { getConfiguredNewznabIndexers, searchNewznab } from '../indexers/newznab';
import { searchProwlarr } from '../indexers/prowlarr';
import {
  buildSearchQueryWaves,
  EXACT_MATCH_SCORE,
  formatBytes,
  getMinMatchScore,
  MIN_MOVIE_MATCH_SCORE,
  MIN_SCENE_MATCH_SCORE,
  parseReleaseInfo,
  rankAndFilterResults,
  scoreCandidate,
} from '../indexers/queryBuilder';
import {
  searchApibay,
  searchKnaben,
  searchSolidtorrents,
  searchSukebei,
  searchTorrentsCsv,
} from '../indexers/torrents';
import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { Stream } from '../types/stremio';
import { signPayload } from '../utils/crypto';
import { evictDeadSceneFromKv } from '../utils/library';
import { evictDeadMovieFromKv } from '../utils/moviesLibrary';
import {
  getIndexedStreams,
  indexerResultToPlayableEntry,
  upsertIndexedStreams,
} from '../utils/playableIndex';
import { addToWantlist } from '../utils/profile';
import { preResolveEasynewsStream, preResolveTorboxStream } from './resolve';

export interface ResolveTokenPayload {
  protocol: 'usenet' | 'torrent' | 'rd' | 'easynews';
  sceneId?: string;
  torboxId?: number;
  fileId?: number;
  url?: string;
  magnet?: string;
  title: string;
  matchHint?: string;
  exp: number; // Unix timestamp (seconds)
}

interface EdgeSearchCacheEntry {
  matchHint: string;
  mediaSummary?: NormalizedMediaItem;
  results: IndexerResult[];
}

// Local PoP edge cache ONLY with short 10-minute TTL so Easynews sig tokens are ALWAYS fresh & local!
// v14-search/ enforces strict matching + stores mediaSummary for live My TorBox Cloud matching.
const EDGE_SEARCH_PREFIX = 'https://cache.nuvio-adult-addon.local/v14-search/';
const EDGE_SEARCH_TTL_SECONDS = 600;
const SINGLE_SCENE_REGEX = /\b(scene\s*\d+|sc\s*\d+|ep\s*\d+|part\s*\d+\s*of|clip\s*\d+|s\d{1,2}e\d{1,2})\b/i;

// Coalesce concurrent /meta prefetch + /stream requests in the same Cloudflare isolate
const inFlightSearches = new Map<string, Promise<IndexerResult[]>>();

function buildMatchHint(mediaItem: NormalizedMediaItem): string {
  const females = mediaItem.performers
    .filter((p) => {
      const g = (p.gender || '').trim().toUpperCase();
      return !g || g === 'FEMALE' || g === 'F' || g === 'WOMAN';
    })
    .slice(0, 2)
    .map((p) => p.creditedAs || p.name)
    .filter(Boolean);
  const parts = [
    ...females,
    mediaItem.title || '',
    mediaItem.date ? mediaItem.date.slice(2).replace(/-/g, '.') : '',
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.join(' ').replace(/\s+/g, ' ').slice(0, 100);
}

function summarizeMediaForCache(item: NormalizedMediaItem): NormalizedMediaItem {
  return {
    id: item.id,
    source: item.source,
    kind: item.kind,
    title: item.title,
    date: item.date,
    site: item.site ? { id: item.site.id, source: item.site.source, name: item.site.name, network: item.site.network } : undefined,
    performers: item.performers.slice(0, 5).map((p) => ({
      id: p.id,
      source: p.source,
      name: p.name,
      creditedAs: p.creditedAs,
      aliases: p.aliases?.slice(0, 4),
      gender: p.gender,
    })),
    tags: [],
    code: item.code,
  };
}

function formatShortFilename(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '')
    .replace(/\s*\[(xc|xvx|rarbg|eztv|yts)[^\]]*\]/gi, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 58) return cleaned;
  return `${cleaned.slice(0, 57).trimEnd()}…`;
}

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default ?? null : null;
  } catch {
    return null;
  }
}

async function readEdgeSearchCache(sceneId: string): Promise<EdgeSearchCacheEntry | null> {
  const cache = getEdgeCache();
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(`${EDGE_SEARCH_PREFIX}${encodeURIComponent(sceneId)}`));
    if (!res) return null;
    const data = (await res.json()) as EdgeSearchCacheEntry | IndexerResult[];
    if (Array.isArray(data)) {
      return data.length > 0 ? { matchHint: '', results: data } : null;
    }
    if (data && Array.isArray(data.results) && data.results.length > 0) {
      return {
        matchHint: data.matchHint || '',
        mediaSummary: data.mediaSummary,
        results: data.results,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function writeEdgeSearchCache(sceneId: string, entry: EdgeSearchCacheEntry): Promise<void> {
  if (entry.results.length === 0) return;
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      new Request(`${EDGE_SEARCH_PREFIX}${encodeURIComponent(sceneId)}`),
      new Response(JSON.stringify(entry), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${EDGE_SEARCH_TTL_SECONDS}`,
        },
      })
    );
  } catch {
    // Non-fatal
  }
}

export function matchCloudItemsList(
  cloudItems: TorBoxCloudItem[],
  mediaItem: NormalizedMediaItem
): IndexerResult[] {
  if (cloudItems.length === 0) return [];
  const minScore = getMinMatchScore(mediaItem);
  const isMovie = mediaItem.kind === 'movie';
  const hits: IndexerResult[] = [];

  for (const cloud of cloudItems) {
    const mainFile = pickMainVideoFile(cloud.files);
    const candidateTitle = cloud.name || mainFile?.short_name || mainFile?.name || '';
    if (!candidateTitle) continue;

    const info = parseReleaseInfo(candidateTitle);
    if (info.isJunk) continue;

    const scoreName = scoreCandidate(candidateTitle, mediaItem);
    const scoreFile =
      mainFile?.short_name && mainFile.short_name !== candidateTitle
        ? scoreCandidate(mainFile.short_name, mediaItem)
        : 0;
    const matchScore = Math.max(scoreName, scoreFile);
    if (matchScore < minScore) continue;

    const sizeBytes = cloud.sizeBytes || mainFile?.size || 0;
    if (isMovie) {
      if (SINGLE_SCENE_REGEX.test(candidateTitle)) continue;
      if (sizeBytes > 0) {
        if (sizeBytes < 0.8 * 1024 ** 3) continue;
        if (info.resolution === '2160p' && sizeBytes < 1.5 * 1024 ** 3) continue;
      }
    }

    hits.push({
      title: candidateTitle,
      protocol: cloud.protocol,
      indexer: cloud.protocol === 'usenet' ? 'My Cloud (Usenet)' : 'My Cloud (Torrent)',
      infoHash: cloud.protocol === 'torrent' ? cloud.hash?.toLowerCase() : undefined,
      sizeBytes,
      pubDate: cloud.updatedAt,
      resolution: info.resolution,
      codec: info.codec,
      container: info.container,
      isCompilation: info.isCompilation,
      isSplitScenes: info.isSplitScenes,
      matchScore,
      cached: true,
      fromMyCloud: true,
      torboxId: cloud.id,
      fileId: cloud.fileId ?? mainFile?.id,
      cacheHash: cloud.hash?.toLowerCase() || `tbid:${cloud.protocol}:${cloud.id}`,
    });
  }

  return hits;
}

async function matchMyCloudForMediaItem(
  torbox: TorBoxClient,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  if (!torbox.isConfigured) return [];
  const cloudItems = await torbox.getMyCloudItems().catch(() => []);
  return matchCloudItemsList(cloudItems, mediaItem);
}

async function searchAllProvidersForScene(
  config: ResolvedConfig,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  const { wave1, wave2 } = buildSearchQueryWaves(mediaItem);
  if (wave1.length === 0 && wave2.length === 0) return [];

  const newznabIndexers = getConfiguredNewznabIndexers(config);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );

  const runWave = async (
    queries: string[],
    timeoutMs: number,
    isWave2: boolean
  ): Promise<IndexerResult[]> => {
    const tasks: Array<Promise<IndexerResult[]>> = [];
    for (let qi = 0; qi < queries.length; qi++) {
      const q = queries[qi];
      // Usenet-first: query all configured Newznab indexers (NZBFinder + NinjaCentral + Extra)
      for (const idx of newznabIndexers) {
        tasks.push(searchNewznab(idx, q, mediaItem, timeoutMs));
      }
      if (useEasynews) {
        tasks.push(
          searchEasynews({
            username: config.easynewsUsername,
            password: config.easynewsPassword,
            query: q,
            mediaItem,
            timeoutMs,
          })
        );
      }
      if (config.enableTorrents) {
        tasks.push(searchKnaben(q, mediaItem, timeoutMs));
        if (qi < 2) {
          tasks.push(searchTorrentsCsv(q, mediaItem, timeoutMs));
          tasks.push(searchSolidtorrents(q, mediaItem, timeoutMs));
          if (isWave2) {
            tasks.push(searchSukebei(q, mediaItem, timeoutMs));
          } else if (qi < 1) {
            tasks.push(searchApibay(q, mediaItem, timeoutMs));
          }
        }
      }
      if (config.enableProwlarr && config.prowlarrUrl && config.prowlarrApiKey && qi < 2) {
        tasks.push(
          searchProwlarr({
            baseUrl: config.prowlarrUrl,
            apiKey: config.prowlarrApiKey,
            query: q,
            mediaItem,
            includeTorrents: config.enableTorrents,
          })
        );
      }
    }
    const batches = await Promise.all(tasks);
    return batches.flat();
  };

  // Wave 1: Usenet-first parallel search across Newznab (NZBFinder + NinjaCentral) + Easynews LAX + Knaben + Torrents-CSV + SolidTorrents + TPB
  const collected = await runWave(wave1.slice(0, 3), 3200, false);

  const minWaveScore = getMinMatchScore(mediaItem);
  const exactNewznabOrEn = collected.filter(
    (r) =>
      r.matchScore >= EXACT_MATCH_SCORE &&
      (r.protocol === 'easynews' || r.protocol === 'usenet')
  ).length;
  const goodHits = collected.filter((r) => r.matchScore >= minWaveScore).length;

  // Wave 2: Only when Wave 1 lacks Exact Usenet/Easynews hits or returned sparse results — adds aliases + Sukebei
  if (wave2.length > 0 && exactNewznabOrEn === 0 && goodHits < 3) {
    const wave2Timeout = goodHits === 0 ? 5000 : 3800;
    const fallback = await runWave(wave2.slice(0, 3), wave2Timeout, true);
    collected.push(...fallback);
  }

  return collected;
}

function searchAllProvidersCoalesced(
  sceneId: string,
  config: ResolvedConfig,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  const existing = inFlightSearches.get(sceneId);
  if (existing) return existing;
  const promise = searchAllProvidersForScene(config, mediaItem).finally(() => {
    inFlightSearches.delete(sceneId);
  });
  inFlightSearches.set(sceneId, promise);
  return promise;
}

async function annotateTorboxCacheStatus(
  config: ResolvedConfig,
  results: IndexerResult[]
): Promise<void> {
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  if (!torbox.isConfigured || results.length === 0) return;

  const usenetHashes = results
    .filter((r) => r.protocol === 'usenet' && !r.fromMyCloud && r.cacheHash)
    .map((r) => r.cacheHash!);
  const torrentHashes = results
    .filter((r) => r.protocol === 'torrent' && !r.fromMyCloud && r.cacheHash)
    .map((r) => r.cacheHash!);

  if (usenetHashes.length === 0 && torrentHashes.length === 0) return;

  const [cachedUsenet, cachedTorrents] = await Promise.all([
    torbox.checkUsenetCached(usenetHashes),
    torbox.checkTorrentCached(torrentHashes),
  ]);

  for (const r of results) {
    if (r.fromMyCloud) continue;
    if (r.protocol === 'usenet' && r.cacheHash) {
      r.cached = cachedUsenet.has(r.cacheHash.toLowerCase());
    } else if (r.protocol === 'torrent' && r.cacheHash) {
      r.cached = cachedTorrents.has(r.cacheHash.toLowerCase());
    }
  }
}

/**
 * Speculative prefetch called asynchronously when the user opens a video Detail page (/meta).
 * Runs the FULL My TorBox Cloud + Newznab (NZBFinder + NinjaCentral) + Easynews + Torrents search
 * + TorBox checkCached + pre-resolves the #1 TorBox Cached CDN URL in the user's local PoP!
 */
export async function prefetchStreamsForScene(
  config: ResolvedConfig,
  rawId: string,
  kv?: KVNamespace,
  userIp?: string
): Promise<void> {
  try {
    const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
    const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);

    // Direct My TorBox Cloud prefetch (pre-resolves direct redirect URL before user taps Play!)
    const tbMatch = id.match(/^tb:(usenet|torrent):(\d+)$/i);
    if (tbMatch) {
      if (!torbox.isConfigured) return;
      const proto = tbMatch[1].toLowerCase() as 'usenet' | 'torrent';
      const torboxId = Number.parseInt(tbMatch[2], 10);
      const cloudItems = await torbox.getMyCloudItems().catch(() => []);
      const found = cloudItems.find((item) => item.protocol === proto && item.id === torboxId);
      if (found) {
        await preResolveTorboxStream(
          config,
          {
            protocol: proto,
            sceneId: id,
            torboxId: found.id,
            fileId: found.fileId,
            title: found.name,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          userIp
        );
      }
      return;
    }

    // Check KV playable_index_v2 first for instant pre-resolve without any indexer search
    const indexed = kv ? await getIndexedStreams(kv, id) : [];
    const exactIndexed = indexed.find(
      (r) =>
        r.matchScore >= EXACT_MATCH_SCORE &&
        (r.protocol === 'usenet' || r.protocol === 'torrent') &&
        r.cached &&
        r.torboxId
    );
    if (exactIndexed) {
      await preResolveTorboxStream(
        config,
        {
          protocol: exactIndexed.protocol as 'usenet' | 'torrent',
          sceneId: id,
          torboxId: exactIndexed.torboxId,
          fileId: exactIndexed.fileId,
          url: exactIndexed.downloadUrl,
          magnet: exactIndexed.magnetUrl,
          title: exactIndexed.title,
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        userIp
      );
      return;
    }

    const existing = await readEdgeSearchCache(id);
    if (existing) return;

    const metadata = new MetadataService(config);
    const mediaItem = await metadata.getMediaItem(id);
    if (!mediaItem) return;

    const matchHint = buildMatchHint(mediaItem);
    const mediaSummary = summarizeMediaForCache(mediaItem);
    const [cloudHits, results] = await Promise.all([
      matchMyCloudForMediaItem(torbox, mediaItem),
      searchAllProvidersCoalesced(id, config, mediaItem),
    ]);
    if (results.length > 0) {
      await annotateTorboxCacheStatus(config, results);
      await writeEdgeSearchCache(id, { matchHint, mediaSummary, results });
    }

    const merged = [...cloudHits, ...results];
    if (merged.length > 0) {
      const minScore = getMinMatchScore(mediaItem);
      const strict = merged.filter((r) => r.matchScore >= minScore);
      const ranked = rankAndFilterResults(strict, config);
      if (kv && ranked.length > 0) {
        const toSave = ranked
          .filter((r) => r.cached || r.protocol === 'easynews')
          .slice(0, 3)
          .map((r) => indexerResultToPlayableEntry(r));
        if (toSave.length > 0) {
          await upsertIndexedStreams(kv, [{ mediaId: id, streams: toSave }]);
        }
      }
      const topCached = ranked.find(
        (r) => (r.protocol === 'torrent' || r.protocol === 'usenet') && r.cached
      );
      if (topCached) {
        await preResolveTorboxStream(
          config,
          {
            protocol: topCached.protocol as 'torrent' | 'usenet',
            sceneId: id,
            torboxId: topCached.torboxId,
            fileId: topCached.fileId,
            url: topCached.downloadUrl,
            magnet: topCached.magnetUrl,
            title: topCached.title,
            matchHint,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          userIp
        );
      } else {
        const topEn = ranked.find((r) => r.protocol === 'easynews' && r.downloadUrl);
        if (topEn?.downloadUrl) {
          await preResolveEasynewsStream(config, {
            protocol: 'easynews',
            sceneId: id,
            url: topEn.downloadUrl,
            title: topEn.title,
            exp: Math.floor(Date.now() / 1000) + 3600,
          });
        }
      }
    }
  } catch {
    // Non-fatal background prefetch
  }
}

export async function handleStream(
  config: ResolvedConfig,
  rawId: string,
  origin: string,
  configPrefix: string,
  extra?: {
    kv?: KVNamespace;
    waitUntil?: (promise: Promise<unknown>) => void;
    userIp?: string;
  }
): Promise<{ streams: Stream[] }> {
  const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 6; // 6-hour token validity
  const prefix = configPrefix ? `/${configPrefix}` : '';

  // Direct My TorBox Cloud item playback (tb:usenet:<id> or tb:torrent:<id>)
  const tbMatch = id.match(/^tb:(usenet|torrent):(\d+)$/i);
  if (tbMatch) {
    if (!torbox.isConfigured) return { streams: [] };
    const proto = tbMatch[1].toLowerCase() as 'usenet' | 'torrent';
    const torboxId = Number.parseInt(tbMatch[2], 10);
    let cloudItems = await torbox.getMyCloudItems().catch(() => []);
    let found = cloudItems.find((item) => item.protocol === proto && item.id === torboxId);
    if (!found) {
      cloudItems = await torbox.getMyCloudItems({ bypassCache: true }).catch(() => []);
      found = cloudItems.find((item) => item.protocol === proto && item.id === torboxId);
    }
    if (!found) return { streams: [] };

    const info = parseReleaseInfo(found.name);
    const protoLabel = proto === 'usenet' ? 'Usenet' : 'Torrent';
    const payload: ResolveTokenPayload = {
      protocol: proto,
      sceneId: id,
      torboxId: found.id,
      fileId: found.fileId,
      title: found.name,
      exp,
    };
    const token = await signPayload(payload, config.signingSecret);
    const resolveUrl = `${origin}${prefix}/resolve/${proto}/${token}`;
    return {
      streams: [
        {
          name: `▶️ Instant Play\n${info.resolution}`,
          description: `🎯 Exact · 📦 ${formatBytes(found.sizeBytes)} · ⚡ Fast-Start · 🔍 My Cloud (${protoLabel})\n📄 ${formatShortFilename(found.name)}`,
          url: resolveUrl,
          behaviorHints: {
            notWebReady: false,
            bingeGroup: config.netflixCleanMode ? 'personal-netflix-primary' : `nuvio-adult-cloud-${proto}-${info.resolution}`,
            filename: found.name,
            videoSize: found.sizeBytes || undefined,
          },
        },
      ],
    };
  }

  // Fast-Return Gate: check KV playable_index_v2 & Edge cache before touching any live indexer!
  const indexedHits = extra?.kv ? await getIndexedStreams(extra.kv, id) : [];
  let cachedEntry: EdgeSearchCacheEntry | null = await readEdgeSearchCache(id);
  const hasExactTorboxIndexed = indexedHits.some(
    (r) =>
      r.matchScore >= EXACT_MATCH_SCORE &&
      (r.protocol === 'usenet' || r.protocol === 'torrent') &&
      Boolean(r.cached) &&
      Boolean(r.torboxId)
  );

  const didFreshSearch = !cachedEntry && !hasExactTorboxIndexed;
  let mediaForCloud: NormalizedMediaItem | undefined = cachedEntry?.mediaSummary;
  let liveCloudHits: IndexerResult[] = [];
  let usedFastReturn = false;

  if (hasExactTorboxIndexed && !cachedEntry) {
    // Instant <120ms return directly from KV playable_index_v2 with 0 indexer calls!
    usedFastReturn = true;
  } else if (!cachedEntry) {
    const metadata = new MetadataService(config);
    const mediaItem = await metadata.getMediaItem(id);

    if (!mediaItem) {
      return { streams: [] };
    }

    mediaForCloud = summarizeMediaForCache(mediaItem);
    const matchHint = buildMatchHint(mediaItem);
    // Check My TorBox Cloud first (L1/L2 cached <1ms) — if Exact cloud hit exists, skip all 7 indexers!
    liveCloudHits = await matchMyCloudForMediaItem(torbox, mediaItem);
    const hasExactCloudHit = liveCloudHits.some((r) => r.matchScore >= EXACT_MATCH_SCORE);

    if (hasExactCloudHit) {
      usedFastReturn = true;
      cachedEntry = { matchHint, mediaSummary: mediaForCloud, results: [] };
    } else {
      const results = await searchAllProvidersCoalesced(id, config, mediaItem);
      if (results.length > 0) {
        await annotateTorboxCacheStatus(config, results);
        cachedEntry = { matchHint, mediaSummary: mediaForCloud, results };
        await writeEdgeSearchCache(id, cachedEntry);
      }
    }
  } else if (mediaForCloud && torbox.isConfigured) {
    // Always merge fresh 30s-cached My TorBox Cloud hits so newly finished NZBs immediately hit #1!
    liveCloudHits = await matchMyCloudForMediaItem(torbox, mediaForCloud);
  }

  const allResults = [...liveCloudHits, ...indexedHits, ...(cachedEntry?.results || [])];
  const matchHint = cachedEntry?.matchHint || '';
  if (allResults.length === 0) {
    if (didFreshSearch && extra?.kv && extra?.waitUntil) {
      if (mediaForCloud) {
        extra.waitUntil(
          addToWantlist(extra.kv, {
            id,
            kind: mediaForCloud.kind === 'movie' ? 'movie' : 'scene',
            title: mediaForCloud.title,
            date: mediaForCloud.date,
            studioName: mediaForCloud.site?.name,
            performerNames: mediaForCloud.performers.map((p) => p.name).slice(0, 4),
          })
        );
      }
      if (id.includes(':scene:')) extra.waitUntil(evictDeadSceneFromKv(extra.kv, id));
      else if (id.includes(':movie:')) extra.waitUntil(evictDeadMovieFromKv(extra.kv, id));
    }
    return { streams: [] };
  }

  const realDebrid = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
  const useRd = config.enableRealDebrid && config.enableTorrents && realDebrid.isConfigured;

  const isFullMovie = id.includes(':movie:');
  const minScore = isFullMovie ? MIN_MOVIE_MATCH_SCORE : MIN_SCENE_MATCH_SCORE;

  let effectiveResults = allResults.filter((r) => {
    if (r.matchScore < minScore) return false;
    if (isFullMovie) {
      if (SINGLE_SCENE_REGEX.test(r.title)) return false;
      if (r.sizeBytes > 0) {
        if (r.sizeBytes < 0.8 * 1024 ** 3) return false;
        if (r.resolution === '2160p' && r.sizeBytes < 1.5 * 1024 ** 3) return false;
      }
    }
    return true;
  });

  // Drop compilations whenever at least one clean non-compilation stream exists
  const nonComp = effectiveResults.filter((r) => !r.isCompilation && (!r.sizeBytes || r.sizeBytes <= 12 * 1024 ** 3));
  if (nonComp.length > 0) {
    effectiveResults = nonComp;
  }

  // Exact-vs-Match pruning: if at least one Exact instant (TorBox cached or Easynews) stream exists,
  // drop weaker dateless ✓ Match guesses completely
  const hasExactInstant = effectiveResults.some(
    (r) =>
      r.matchScore >= EXACT_MATCH_SCORE &&
      (r.protocol === 'easynews' || Boolean(r.cached))
  );
  if (hasExactInstant) {
    effectiveResults = effectiveResults.filter((r) => r.matchScore >= EXACT_MATCH_SCORE);
  } else {
    const bestScore = effectiveResults.reduce((max, r) => (r.matchScore > max ? r.matchScore : max), 0);
    if (bestScore >= 80) {
      const relFloor = Math.max(minScore, bestScore - 25);
      effectiveResults = effectiveResults.filter((r) => r.matchScore >= relFloor);
    }
  }

  const ranked = rankAndFilterResults(effectiveResults, config);

  const exactCloud: Stream[] = [];
  const exactTorbox: Stream[] = [];
  const exactEasynews: Stream[] = [];
  const exactRd: Stream[] = [];
  const goodCloud: Stream[] = [];
  const goodTorbox: Stream[] = [];
  const goodEasynews: Stream[] = [];
  const goodRd: Stream[] = [];

  for (const candidate of ranked) {
    const isExact = candidate.matchScore >= EXACT_MATCH_SCORE;
    const matchBadge = isExact ? '🎯 Exact' : '✓ Match';
    const isFastSeekMp4 =
      candidate.container === 'mp4' &&
      (candidate.resolution === '1080p' || candidate.resolution === '720p') &&
      (!candidate.sizeBytes || candidate.sizeBytes <= 3.5 * 1024 ** 3);
    const fastStartBadge =
      candidate.moovFastStart === true ? '⚡ Fast-Start' : isFastSeekMp4 ? '⚡ Fast-Seek' : null;
    const compactMeta = [
      matchBadge,
      `📦 ${formatBytes(candidate.sizeBytes)}`,
      candidate.codec ? `🎞️ ${candidate.codec}` : null,
      candidate.container === 'mp4' ? 'MP4' : candidate.container === 'mkv' ? 'MKV' : null,
      fastStartBadge,
      candidate.isSplitScenes ? '📂 Split Scenes' : null,
      candidate.isCompilation ? '📚 Compilation' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const shortFile = formatShortFilename(candidate.title);
    const primaryBinge = config.netflixCleanMode ? 'personal-netflix-primary' : undefined;

    // 1. Easynews instant HTTPS stream
    if (candidate.protocol === 'easynews' && candidate.downloadUrl) {
      const enPayload: ResolveTokenPayload = {
        protocol: 'easynews',
        sceneId: id,
        url: candidate.downloadUrl,
        title: candidate.title,
        matchHint,
        exp,
      };
      const enToken = await signPayload(enPayload, config.signingSecret);
      const enResolveUrl = `${origin}${prefix}/resolve/easynews/${enToken}`;

      const target = isExact ? exactEasynews : goodEasynews;
      target.push({
        name: `⚡ Easynews\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 Easynews\n📄 ${shortFile}`,
        url: enResolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: primaryBinge || `nuvio-adult-easynews-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
      continue;
    }

    // 2. My TorBox Cloud / TorBox Cached stream (Usenet already ordered ahead of Torrent by rankAndFilterResults)
    if (torbox.isConfigured && candidate.cached) {
      const payload: ResolveTokenPayload = {
        protocol: candidate.protocol,
        sceneId: id,
        torboxId: candidate.torboxId,
        fileId: candidate.fileId,
        url: candidate.downloadUrl,
        magnet: candidate.magnetUrl,
        title: candidate.title,
        matchHint,
        exp,
      };
      const token = await signPayload(payload, config.signingSecret);
      const resolveUrl = `${origin}${prefix}/resolve/${candidate.protocol}/${token}`;
      const protoLabel = candidate.protocol === 'usenet' ? 'Usenet' : 'Torrent';
      const streamName = candidate.fromMyCloud
        ? `☁️ TorBox Cloud\n${candidate.resolution}`
        : `⚡ TorBox ${protoLabel}\n${candidate.resolution}`;

      const target = candidate.fromMyCloud
        ? isExact
          ? exactCloud
          : goodCloud
        : isExact
          ? exactTorbox
          : goodTorbox;
      target.push({
        name: streamName,
        description: `${compactMeta} · 🔍 ${candidate.indexer}\n📄 ${shortFile}`,
        url: resolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: primaryBinge || `nuvio-adult-${candidate.fromMyCloud ? 'cloud' : candidate.protocol}-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }

    // 3. Real-Debrid torrent stream (AU/APAC CDN for fast seeking)
    if (
      useRd &&
      candidate.protocol === 'torrent' &&
      !candidate.fromMyCloud &&
      (candidate.magnetUrl || candidate.infoHash)
    ) {
      const magnet =
        candidate.magnetUrl || `magnet:?xt=urn:btih:${candidate.infoHash}`;
      const rdPayload: ResolveTokenPayload = {
        protocol: 'rd',
        sceneId: id,
        magnet,
        title: candidate.title,
        matchHint,
        exp,
      };
      const rdToken = await signPayload(rdPayload, config.signingSecret);
      const rdResolveUrl = `${origin}${prefix}/resolve/rd/${rdToken}`;

      const target = isExact ? exactRd : goodRd;
      target.push({
        name: `🎬 Real-Debrid\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 ${candidate.indexer}\n📄 ${shortFile}`,
        url: rdResolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: primaryBinge || `nuvio-adult-rd-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }
  }

  // Preserve confidence tiers when merging providers:
  // Tier 1 (Exact >= 75): My Cloud -> TorBox Usenet -> TorBox Torrent -> Easynews LAX -> Real-Debrid
  // Tier 2 (Match < 75):  My Cloud -> TorBox Usenet -> TorBox Torrent -> Easynews LAX -> Real-Debrid
  const rawOrdered = [
    ...exactCloud.slice(0, 4),
    ...exactTorbox.slice(0, 6),
    ...exactEasynews.slice(0, 7),
    ...exactRd.slice(0, 4),
    ...goodCloud.slice(0, 4),
    ...goodTorbox.slice(0, 6),
    ...goodEasynews.slice(0, 7),
    ...goodRd.slice(0, 4),
  ];

  // Netflix Clean Mode (default ON): curate 3-5 clean, distinct streams with #1 labeled "▶️ Instant Play"
  let instantStreams: Stream[];
  if (config.netflixCleanMode && rawOrdered.length > 0) {
    const picked: Stream[] = [];
    const primary = rawOrdered[0];
    const primaryRes = primary.name.split('\n')[1] || '1080p';
    picked.push({
      ...primary,
      name: `▶️ Instant Play\n${primaryRes}`,
    });

    // Optional distinct 4K UHD instant stream (if primary wasn't already 2160p)
    if (primaryRes !== '2160p') {
      const uhd = rawOrdered.find(
        (s, idx) => idx > 0 && s.name.includes('2160p') && !s.name.includes('Real-Debrid')
      );
      if (uhd) {
        picked.push({
          ...uhd,
          name: `✨ 4K UHD\n2160p`,
        });
      }
    }

    // Add 1 Easynews backup (if not already picked) and 1 Real-Debrid backup (if not already picked)
    const usedUrls = new Set(picked.map((p) => p.url));
    const enBackup = rawOrdered.find((s) => !usedUrls.has(s.url) && s.name.includes('Easynews'));
    if (enBackup) {
      picked.push(enBackup);
      usedUrls.add(enBackup.url);
    }
    const rdBackup = rawOrdered.find((s) => !usedUrls.has(s.url) && s.name.includes('Real-Debrid'));
    if (rdBackup) {
      picked.push(rdBackup);
      usedUrls.add(rdBackup.url);
    }
    // Fill up to 4 cards if fewer distinct backups were present
    for (const s of rawOrdered) {
      if (picked.length >= 4) break;
      if (!usedUrls.has(s.url)) {
        picked.push(s);
        usedUrls.add(s.url);
      }
    }
    instantStreams = picked.slice(0, 5);
  } else {
    instantStreams = rawOrdered.slice(0, 20);
  }

  // Persist top 3 instant candidates into KV playable_index_v2 on fresh searches for instant future opens
  if (!usedFastReturn && extra?.kv && extra?.waitUntil && ranked.length > 0) {
    const toIndex = ranked
      .filter((r) => r.cached || r.protocol === 'easynews')
      .slice(0, 3)
      .map((r) => indexerResultToPlayableEntry(r));
    if (toIndex.length > 0) {
      extra.waitUntil(upsertIndexedStreams(extra.kv, [{ mediaId: id, streams: toIndex }]));
    }
  }

  // Pre-resolve #1 TorBox Cached CDN URL (or #1 Easynews LAX URL) in background so tapping Play redirects in < 25ms
  const firstTorboxCandidate = ranked.find(
    (r) => (r.protocol === 'torrent' || r.protocol === 'usenet') && r.cached
  );
  if (firstTorboxCandidate && extra?.waitUntil) {
    extra.waitUntil(
      preResolveTorboxStream(
        config,
        {
          protocol: firstTorboxCandidate.protocol as 'torrent' | 'usenet',
          sceneId: id,
          torboxId: firstTorboxCandidate.torboxId,
          fileId: firstTorboxCandidate.fileId,
          url: firstTorboxCandidate.downloadUrl,
          magnet: firstTorboxCandidate.magnetUrl,
          title: firstTorboxCandidate.title,
          matchHint,
          exp,
        },
        extra.userIp
      )
    );
  } else if (extra?.waitUntil) {
    const firstEn = ranked.find((r) => r.protocol === 'easynews' && r.downloadUrl);
    if (firstEn?.downloadUrl) {
      extra.waitUntil(
        preResolveEasynewsStream(config, {
          protocol: 'easynews',
          sceneId: id,
          url: firstEn.downloadUrl,
          title: firstEn.title,
          exp,
        })
      );
    }
  }

  // Self-heal dead legacy cards: if a fresh full search finds 0 strict TorBox/Easynews instant streams,
  // quietly remove the dead card from KV so it stops appearing in Home rows.
  const strictInstantCount =
    exactCloud.length +
    goodCloud.length +
    exactTorbox.length +
    goodTorbox.length +
    exactEasynews.length +
    goodEasynews.length;
  if (didFreshSearch && strictInstantCount === 0 && extra?.kv && extra?.waitUntil) {
    if (id.includes(':scene:')) {
      extra.waitUntil(evictDeadSceneFromKv(extra.kv, id));
    } else if (id.includes(':movie:')) {
      extra.waitUntil(evictDeadMovieFromKv(extra.kv, id));
    }
  }

  if (instantStreams.length > 0) {
    return { streams: instantStreams };
  }

  // Fallback ONLY when 0 instant streams exist (enabled for BOTH Scenes and Full Movies!):
  // show clickable "⏳ Cache & Play (NZB)" first (TorBox Pro pulls NZBs in ~30-90s), then seeded torrents
  if (torbox.isConfigured) {
    const strictFallback = allResults.filter((r) => {
      if (r.matchScore < minScore || r.isCompilation) return false;
      if (r.protocol === 'torrent' && (r.seeders ?? 0) < 1) return false;
      if (isFullMovie) {
        if (SINGLE_SCENE_REGEX.test(r.title)) return false;
        if (r.sizeBytes > 0) {
          if (r.sizeBytes < 0.8 * 1024 ** 3) return false;
          if (r.resolution === '2160p' && r.sizeBytes < 1.5 * 1024 ** 3) return false;
        }
      }
      return true;
    });
    const fallbackRanked = rankAndFilterResults(strictFallback, config, {
      includeUncachedFallback: true,
    });
    const cacheAndPlayStreams: Stream[] = [];
    for (const candidate of fallbackRanked.slice(0, 8)) {
      if (candidate.protocol !== 'usenet' && candidate.protocol !== 'torrent') continue;
      if (candidate.protocol === 'usenet' && !candidate.downloadUrl) continue;
      if (candidate.protocol === 'torrent' && !candidate.magnetUrl) continue;

      const payload: ResolveTokenPayload = {
        protocol: candidate.protocol,
        sceneId: id,
        url: candidate.downloadUrl,
        magnet: candidate.magnetUrl,
        title: candidate.title,
        matchHint,
        exp,
      };
      const token = await signPayload(payload, config.signingSecret);
      const resolveUrl = `${origin}${prefix}/resolve/${candidate.protocol}/${token}`;
      const protoLabel = candidate.protocol === 'usenet' ? 'NZB' : 'Torrent';
      const etaLabel = candidate.protocol === 'usenet' ? 'Caches in ~30–90s' : 'Caches in ~1–3m';
      const matchBadge = candidate.matchScore >= EXACT_MATCH_SCORE ? '🎯 Exact' : '✓ Match';
      const compactMeta = [
        matchBadge,
        `📦 ${formatBytes(candidate.sizeBytes)}`,
        candidate.codec ? `🎞️ ${candidate.codec}` : null,
        candidate.isSplitScenes ? '📂 Split Scenes' : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const shortFile = formatShortFilename(candidate.title);

      cacheAndPlayStreams.push({
        name: `⏳ Cache & Play (${protoLabel})\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 ${candidate.indexer} · ${etaLabel}\n📄 ${shortFile}`,
        url: resolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: `nuvio-adult-cache-${candidate.protocol}-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }
    return { streams: cacheAndPlayStreams };
  }

  return { streams: [] };
}

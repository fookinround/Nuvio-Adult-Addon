import { RealDebridClient } from '../debrid/realdebrid';
import { TorBoxClient } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { searchNewznab, type NewznabIndexerConfig } from '../indexers/newznab';
import { searchProwlarr } from '../indexers/prowlarr';
import {
  buildSearchQueryWaves,
  formatBytes,
  rankAndFilterResults,
} from '../indexers/queryBuilder';
import {
  searchApibay,
  searchBitsearch,
  searchKnaben,
  searchSolidtorrents,
} from '../indexers/torrents';
import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { Stream } from '../types/stremio';
import { signPayload } from '../utils/crypto';
import { preResolveTorboxStream } from './resolve';

export interface ResolveTokenPayload {
  protocol: 'usenet' | 'torrent' | 'rd' | 'easynews';
  sceneId?: string;
  url?: string;
  magnet?: string;
  title: string;
  exp: number; // Unix timestamp (seconds)
}

// Local PoP edge cache ONLY with short 10-minute TTL so Easynews sig tokens are ALWAYS fresh & local!
// v12-search/ includes pre-annotated TorBox checkCached status so /stream skips redundant TorBox calls.
const EDGE_SEARCH_PREFIX = 'https://cache.nuvio-adult-addon.local/v12-search/';
const EDGE_SEARCH_TTL_SECONDS = 600;

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default ?? null : null;
  } catch {
    return null;
  }
}

async function readEdgeSearchCache(sceneId: string): Promise<IndexerResult[] | null> {
  const cache = getEdgeCache();
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(`${EDGE_SEARCH_PREFIX}${encodeURIComponent(sceneId)}`));
    if (!res) return null;
    const data = (await res.json()) as IndexerResult[];
    return Array.isArray(data) && data.length > 0 ? data : null;
  } catch {
    return null;
  }
}

async function writeEdgeSearchCache(sceneId: string, results: IndexerResult[]): Promise<void> {
  if (results.length === 0) return;
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      new Request(`${EDGE_SEARCH_PREFIX}${encodeURIComponent(sceneId)}`),
      new Response(JSON.stringify(results), {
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

async function searchAllProvidersForScene(
  config: ResolvedConfig,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  const { wave1, wave2 } = buildSearchQueryWaves(mediaItem);
  if (wave1.length === 0 && wave2.length === 0) return [];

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

  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );

  const runWave = async (
    queries: string[],
    timeoutMs: number,
    includeSlowTorrentSites: boolean
  ): Promise<IndexerResult[]> => {
    const tasks: Array<Promise<IndexerResult[]>> = [];
    for (let qi = 0; qi < queries.length; qi++) {
      const q = queries[qi];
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
        tasks.push(searchApibay(q, mediaItem, timeoutMs));
        if (includeSlowTorrentSites && qi < 2) {
          tasks.push(searchSolidtorrents(q, mediaItem, timeoutMs));
          tasks.push(searchBitsearch(q, mediaItem, timeoutMs));
        }
      }
      if (qi < 2) {
        for (const idx of newznabIndexers) {
          tasks.push(searchNewznab(idx, q, mediaItem));
        }
      }
      if (config.enableProwlarr && config.prowlarrUrl && config.prowlarrApiKey) {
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

  // Wave 1: Fast 2.8s parallel search across Easynews + Knaben + TPB + NZBFinder + Treasure Maps
  const collected = await runWave(wave1.slice(0, 3), 2800, false);

  const easynewsHits = collected.filter(
    (r) => r.protocol === 'easynews' && r.matchScore >= 45
  ).length;
  const torrentHits = collected.filter(
    (r) => r.protocol === 'torrent' && r.matchScore >= 45
  ).length;

  // Wave 2: Only when Wave 1 finds sparse results — include BitSearch/SolidTorrents + aliases
  if (wave2.length > 0 && easynewsHits < 1 && torrentHits < 2) {
    const wave2Timeout = easynewsHits === 0 && torrentHits === 0 ? 5500 : 3800;
    const fallback = await runWave(wave2.slice(0, 4), wave2Timeout, true);
    collected.push(...fallback);
  }

  return collected;
}

async function annotateTorboxCacheStatus(
  config: ResolvedConfig,
  results: IndexerResult[]
): Promise<void> {
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  if (!torbox.isConfigured || results.length === 0) return;

  const usenetHashes = results
    .filter((r) => r.protocol === 'usenet' && r.cacheHash)
    .map((r) => r.cacheHash!);
  const torrentHashes = results
    .filter((r) => r.protocol === 'torrent' && r.cacheHash)
    .map((r) => r.cacheHash!);

  if (usenetHashes.length === 0 && torrentHashes.length === 0) return;

  const [cachedUsenet, cachedTorrents] = await Promise.all([
    torbox.checkUsenetCached(usenetHashes),
    torbox.checkTorrentCached(torrentHashes),
  ]);

  for (const r of results) {
    if (r.protocol === 'usenet' && r.cacheHash) {
      r.cached = cachedUsenet.has(r.cacheHash.toLowerCase());
    } else if (r.protocol === 'torrent' && r.cacheHash) {
      r.cached = cachedTorrents.has(r.cacheHash.toLowerCase());
    }
  }
}

/**
 * Speculative prefetch called asynchronously when the user opens a video Detail page (/meta).
 * Runs the FULL Easynews + TorBox + Real-Debrid search + TorBox checkCached + pre-resolves the #1
 * TorBox Cached CDN URL in the user's local Cloudflare PoP so tapping Play is nearly instantaneous!
 */
export async function prefetchStreamsForScene(
  config: ResolvedConfig,
  rawId: string,
  _kv?: KVNamespace,
  userIp?: string
): Promise<void> {
  try {
    const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
    const existing = await readEdgeSearchCache(id);
    if (existing) return;

    const metadata = new MetadataService(config);
    const mediaItem = await metadata.getMediaItem(id);
    if (!mediaItem) return;

    const results = await searchAllProvidersForScene(config, mediaItem);
    if (results.length > 0) {
      await annotateTorboxCacheStatus(config, results);
      await writeEdgeSearchCache(id, results);

      // Background pre-resolve #1 TorBox Cached stream's direct CDN URL (using user's real IP for nearest CDN!)
      const ranked = rankAndFilterResults(results, config);
      const topCached = ranked.find(
        (r) => (r.protocol === 'torrent' || r.protocol === 'usenet') && r.cached
      );
      if (topCached) {
        await preResolveTorboxStream(
          config,
          {
            protocol: topCached.protocol as 'torrent' | 'usenet',
            sceneId: id,
            url: topCached.downloadUrl,
            magnet: topCached.magnetUrl,
            title: topCached.title,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          userIp
        );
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

  // Check local PoP Edge Cache (already includes TorBox checkCached status!)
  let allResults: IndexerResult[] | null = await readEdgeSearchCache(id);

  if (!allResults) {
    const metadata = new MetadataService(config);
    const mediaItem = await metadata.getMediaItem(id);

    if (!mediaItem) {
      return { streams: [] };
    }

    allResults = await searchAllProvidersForScene(config, mediaItem);
    if (allResults.length > 0) {
      await annotateTorboxCacheStatus(config, allResults);
      await writeEdgeSearchCache(id, allResults);
    }
  }

  if (!allResults || allResults.length === 0) {
    return { streams: [] };
  }

  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const realDebrid = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
  const useRd = config.enableRealDebrid && config.enableTorrents && realDebrid.isConfigured;

  const isFullMovie = id.includes(':movie:');
  const SINGLE_SCENE_REGEX = /\b(scene\s*\d+|sc\s*\d+|ep\s*\d+|part\s*\d+\s*of|clip\s*\d+|s\d{1,2}e\d{1,2})\b/i;
  const effectiveResults = isFullMovie
    ? allResults.filter((r) => {
        if (r.matchScore < 45) return false;
        if (SINGLE_SCENE_REGEX.test(r.title)) return false;
        if (r.sizeBytes > 0) {
          if (r.sizeBytes < 0.8 * 1024 ** 3) return false;
          if (r.resolution === '2160p' && r.sizeBytes < 1.5 * 1024 ** 3) return false;
        }
        return true;
      })
    : allResults;

  const ranked = rankAndFilterResults(effectiveResults, config);
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 6; // 6-hour token validity
  const prefix = configPrefix ? `/${configPrefix}` : '';

  const easynewsStreams: Stream[] = [];
  const torboxStreams: Stream[] = [];
  const rdStreams: Stream[] = [];

  for (const candidate of ranked) {
    const isFastSeekMp4 =
      candidate.container === 'mp4' &&
      (candidate.resolution === '1080p' || candidate.resolution === '720p') &&
      (!candidate.sizeBytes || candidate.sizeBytes <= 3.5 * 1024 ** 3);
    const compactMeta = [
      `📦 ${formatBytes(candidate.sizeBytes)}`,
      candidate.codec ? `🎞️ ${candidate.codec}` : null,
      candidate.container === 'mp4' ? 'MP4' : candidate.container === 'mkv' ? 'MKV' : null,
      isFastSeekMp4 ? '⚡ Fast-Seek' : null,
      candidate.isCompilation ? '📚 Compilation' : null,
    ]
      .filter(Boolean)
      .join(' · ');

    // 1. Easynews instant HTTPS stream
    if (candidate.protocol === 'easynews' && candidate.downloadUrl) {
      const enPayload: ResolveTokenPayload = {
        protocol: 'easynews',
        sceneId: id,
        url: candidate.downloadUrl,
        title: candidate.title,
        exp,
      };
      const enToken = await signPayload(enPayload, config.signingSecret);
      const enResolveUrl = `${origin}${prefix}/resolve/easynews/${enToken}`;

      easynewsStreams.push({
        name: `⚡ Easynews\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 Easynews`,
        url: enResolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: `nuvio-adult-easynews-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
      continue;
    }

    // 2. TorBox Cached stream
    if (torbox.isConfigured && candidate.cached) {
      const payload: ResolveTokenPayload = {
        protocol: candidate.protocol,
        sceneId: id,
        url: candidate.downloadUrl,
        magnet: candidate.magnetUrl,
        title: candidate.title,
        exp,
      };
      const token = await signPayload(payload, config.signingSecret);
      const resolveUrl = `${origin}${prefix}/resolve/${candidate.protocol}/${token}`;
      const protoLabel = candidate.protocol === 'usenet' ? 'Usenet' : 'Torrent';

      torboxStreams.push({
        name: `⚡ TorBox ${protoLabel}\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 ${candidate.indexer}`,
        url: resolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: `nuvio-adult-${candidate.protocol}-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }

    // 3. Real-Debrid torrent stream (AU/APAC CDN for fast seeking)
    if (useRd && candidate.protocol === 'torrent' && (candidate.magnetUrl || candidate.infoHash)) {
      const magnet =
        candidate.magnetUrl || `magnet:?xt=urn:btih:${candidate.infoHash}`;
      const rdPayload: ResolveTokenPayload = {
        protocol: 'rd',
        sceneId: id,
        magnet,
        title: candidate.title,
        exp,
      };
      const rdToken = await signPayload(rdPayload, config.signingSecret);
      const rdResolveUrl = `${origin}${prefix}/resolve/rd/${rdToken}`;

      rdStreams.push({
        name: `🎬 Real-Debrid\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 ${candidate.indexer}`,
        url: rdResolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: `nuvio-adult-rd-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }
  }

  // Balanced Top 20: TorBox Cached #1 (0.10s) -> Easynews LAX #2 (0.30s instant) -> Real-Debrid #3
  const topTorbox = torboxStreams.slice(0, 6);
  const topEasynews = easynewsStreams.slice(0, 9);
  const topRd = rdStreams.slice(0, 5);
  const instantStreams = [...topTorbox, ...topEasynews, ...topRd].slice(0, 20);

  // Pre-resolve the #1 TorBox Cached CDN URL in background so tapping Play redirects in < 30ms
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
          url: firstTorboxCandidate.downloadUrl,
          magnet: firstTorboxCandidate.magnetUrl,
          title: firstTorboxCandidate.title,
          exp,
        },
        extra.userIp
      )
    );
  }

  if (instantStreams.length > 0 || isFullMovie) {
    return { streams: instantStreams };
  }

  // Fallback ONLY when 0 instant streams exist: show clickable "⏳ Cache & Play" NZB/Torrent options
  if (torbox.isConfigured) {
    const fallbackRanked = rankAndFilterResults(allResults, config, {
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
        exp,
      };
      const token = await signPayload(payload, config.signingSecret);
      const resolveUrl = `${origin}${prefix}/resolve/${candidate.protocol}/${token}`;
      const protoLabel = candidate.protocol === 'usenet' ? 'NZB' : 'Torrent';
      const compactMeta = [
        `📦 ${formatBytes(candidate.sizeBytes)}`,
        candidate.codec ? `🎞️ ${candidate.codec}` : null,
        candidate.isCompilation ? '📚 Compilation' : null,
      ]
        .filter(Boolean)
        .join(' · ');

      cacheAndPlayStreams.push({
        name: `⏳ Cache & Play (${protoLabel})\n${candidate.resolution}`,
        description: `${compactMeta} · 🔍 ${candidate.indexer} · Caches in ~1–3m`,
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

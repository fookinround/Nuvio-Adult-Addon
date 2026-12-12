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
import { searchApibay, searchKnaben } from '../indexers/torrents';
import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult } from '../types/metadata';
import type { Stream } from '../types/stremio';
import { withEdgeCache } from '../utils/cache';
import { signPayload } from '../utils/crypto';

export interface ResolveTokenPayload {
  protocol: 'usenet' | 'torrent' | 'rd' | 'easynews';
  sceneId?: string;
  url?: string;
  magnet?: string;
  title: string;
  exp: number; // Unix timestamp (seconds)
}

export async function handleStream(
  config: ResolvedConfig,
  rawId: string,
  origin: string,
  configPrefix: string
): Promise<{ streams: Stream[] }> {
  const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
  const metadata = new MetadataService(config);
  const mediaItem = await metadata.getMediaItem(id);

  if (!mediaItem) {
    return { streams: [] };
  }

  const { wave1, wave2 } = buildSearchQueryWaves(mediaItem);
  if (wave1.length === 0 && wave2.length === 0) {
    return { streams: [] };
  }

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

  const runQueriesInParallel = async (queries: string[]): Promise<IndexerResult[]> => {
    const tasks: Array<Promise<IndexerResult[]>> = [];
    for (const q of queries) {
      for (const idx of newznabIndexers) {
        tasks.push(searchNewznab(idx, q, mediaItem));
      }
      if (useEasynews) {
        tasks.push(
          searchEasynews({
            username: config.easynewsUsername,
            password: config.easynewsPassword,
            query: q,
            mediaItem,
          })
        );
      }
      if (config.enableTorrents) {
        tasks.push(searchApibay(q, mediaItem));
        tasks.push(searchKnaben(q, mediaItem));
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

  const allResults = await withEdgeCache<IndexerResult[]>(`v8:search:${id}`, 300, async () => {
    const collected = await runQueriesInParallel(wave1);

    const instantHits = collected.filter((r) => r.protocol === 'easynews' && r.matchScore >= 50).length;
    const strongHits = collected.filter((r) => r.matchScore >= 55).length;

    if (wave2.length > 0 && instantHits < 3 && strongHits < 6) {
      const fallback = await runQueriesInParallel(wave2);
      collected.push(...fallback);
    }

    return collected;
  });

  if (allResults.length === 0) {
    return { streams: [] };
  }

  // Batch check TorBox cache status for Usenet & Torrents
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const realDebrid = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
  const useRd = config.enableRealDebrid && config.enableTorrents && realDebrid.isConfigured;

  if (torbox.isConfigured) {
    const usenetHashes = allResults
      .filter((r) => r.protocol === 'usenet' && r.cacheHash)
      .map((r) => r.cacheHash!);
    const torrentHashes = allResults
      .filter((r) => r.protocol === 'torrent' && r.cacheHash)
      .map((r) => r.cacheHash!);

    const [cachedUsenet, cachedTorrents] = await Promise.all([
      torbox.checkUsenetCached(usenetHashes),
      torbox.checkTorrentCached(torrentHashes),
    ]);

    for (const r of allResults) {
      if (r.protocol === 'usenet' && r.cacheHash) {
        r.cached = cachedUsenet.has(r.cacheHash.toLowerCase());
      } else if (r.protocol === 'torrent' && r.cacheHash) {
        r.cached = cachedTorrents.has(r.cacheHash.toLowerCase());
      }
    }
  }

  const ranked = rankAndFilterResults(allResults, config);
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 6; // 6-hour token validity
  const prefix = configPrefix ? `/${configPrefix}` : '';

  const easynewsStreams: Stream[] = [];
  const torboxStreams: Stream[] = [];
  const rdStreams: Stream[] = [];

  for (const candidate of ranked) {
    const compactMeta = [
      `📦 ${formatBytes(candidate.sizeBytes)}`,
      candidate.codec ? `🎞️ ${candidate.codec}` : null,
      candidate.container === 'mp4' ? 'MP4' : candidate.container === 'mkv' ? 'MKV' : null,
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

    // 2. TorBox Cached stream ONLY (hide uncached Usenet NZBs & uncached TorBox torrents)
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

    // 3. Real-Debrid torrent backup (below Easynews & TorBox Cached)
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

  // Final order: Easynews #1 -> TorBox Cached #2 -> Real-Debrid backup #3, capped at Top 12
  const streams = [...easynewsStreams, ...torboxStreams, ...rdStreams].slice(0, 12);
  return { streams };
}

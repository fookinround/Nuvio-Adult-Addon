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

  const allResults = await withEdgeCache<IndexerResult[]>(`v6:search:${id}`, 300, async () => {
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

  const ranked = rankAndFilterResults(allResults, config).slice(0, 20);
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 6; // 6-hour token validity
  const prefix = configPrefix ? `/${configPrefix}` : '';

  const streams: Stream[] = [];
  for (const candidate of ranked) {
    const metaLine = [
      `📦 ${formatBytes(candidate.sizeBytes)}`,
      candidate.codec ? `🎞️ ${candidate.codec}` : null,
      `🔍 ${candidate.indexer}`,
      candidate.protocol === 'torrent' && candidate.seeders !== undefined
        ? `👤 ${candidate.seeders}`
        : null,
    ]
      .filter(Boolean)
      .join('  •  ');

    // Easynews instant Usenet stream
    if (candidate.protocol === 'easynews' && candidate.downloadUrl) {
      const enPayload: ResolveTokenPayload = {
        protocol: 'easynews',
        url: candidate.downloadUrl,
        title: candidate.title,
        exp,
      };
      const enToken = await signPayload(enPayload, config.signingSecret);
      const enResolveUrl = `${origin}${prefix}/resolve/easynews/${enToken}`;

      streams.push({
        name: `⚡ Easynews\n${candidate.resolution}`,
        description: `${candidate.title}\n${metaLine}`,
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

    // TorBox stream (Usenet or Torrent)
    if (torbox.isConfigured || candidate.protocol === 'usenet') {
      const payload: ResolveTokenPayload = {
        protocol: candidate.protocol,
        url: candidate.downloadUrl,
        magnet: candidate.magnetUrl,
        title: candidate.title,
        exp,
      };
      const token = await signPayload(payload, config.signingSecret);
      const resolveUrl = `${origin}${prefix}/resolve/${candidate.protocol}/${token}`;

      const badge = candidate.cached ? '⚡' : '☁️';
      const protoLabel = candidate.protocol === 'usenet' ? 'Usenet' : 'Torrent';

      streams.push({
        name: `${badge} TorBox ${protoLabel}\n${candidate.resolution}`,
        description: `${candidate.title}\n${metaLine}`,
        url: resolveUrl,
        behaviorHints: {
          notWebReady: false,
          bingeGroup: `nuvio-adult-${candidate.protocol}-${candidate.resolution}`,
          filename: candidate.title,
          videoSize: candidate.sizeBytes || undefined,
        },
      });
    }

    // Real-Debrid stream (Torrents only — RD does not support Usenet NZBs)
    if (useRd && candidate.protocol === 'torrent' && (candidate.magnetUrl || candidate.infoHash)) {
      const magnet =
        candidate.magnetUrl || `magnet:?xt=urn:btih:${candidate.infoHash}`;
      const rdPayload: ResolveTokenPayload = {
        protocol: 'rd',
        magnet,
        title: candidate.title,
        exp,
      };
      const rdToken = await signPayload(rdPayload, config.signingSecret);
      const rdResolveUrl = `${origin}${prefix}/resolve/rd/${rdToken}`;

      streams.push({
        name: `🎬 Real-Debrid\n${candidate.resolution}`,
        description: `${candidate.title}\n${metaLine}`,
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

  return { streams };
}

import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import { md5Hex } from '../utils/crypto';
import { getMinMatchScore, parseReleaseInfo, scoreCandidate } from './queryBuilder';

interface ProwlarrSearchItem {
  title?: string;
  protocol?: 'usenet' | 'torrent';
  indexer?: string;
  downloadUrl?: string;
  magnetUrl?: string;
  infoHash?: string;
  size?: number;
  publishDate?: string;
  seeders?: number;
}

function extractInfoHashFromMagnet(magnet?: string): string | undefined {
  if (!magnet) return undefined;
  const match = magnet.match(/xt=urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return match?.[1]?.toLowerCase();
}

export async function searchProwlarr(opts: {
  baseUrl: string;
  apiKey: string;
  query: string;
  mediaItem: NormalizedMediaItem;
  includeTorrents: boolean;
}): Promise<IndexerResult[]> {
  if (!opts.baseUrl || !opts.apiKey) return [];

  const url = new URL(`${opts.baseUrl.replace(/\/+$/, '')}/api/v1/search`);
  url.searchParams.set('query', opts.query);
  url.searchParams.set('categories', '6000');
  url.searchParams.set('type', 'search');
  url.searchParams.set('limit', '40');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch(url.toString(), {
      headers: {
        'X-Api-Key': opts.apiKey,
        Accept: 'application/json',
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as ProwlarrSearchItem[];
    if (!Array.isArray(data)) return [];

    const results: IndexerResult[] = [];
    for (const item of data) {
      const title = item.title?.trim();
      if (!title) continue;

      const protocol = item.protocol === 'torrent' ? 'torrent' : 'usenet';
      if (protocol === 'torrent' && !opts.includeTorrents) continue;

      const info = parseReleaseInfo(title);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(title, opts.mediaItem);
      if (matchScore < getMinMatchScore(opts.mediaItem)) continue;

      if (protocol === 'usenet') {
        if (!item.downloadUrl) continue;
        results.push({
          title,
          protocol: 'usenet',
          indexer: item.indexer ? `Prowlarr:${item.indexer}` : 'Prowlarr',
          downloadUrl: item.downloadUrl,
          sizeBytes: item.size ?? 0,
          pubDate: item.publishDate,
          resolution: info.resolution,
          codec: info.codec,
          isSplitScenes: info.isSplitScenes,
          matchScore,
          cacheHash: md5Hex(item.downloadUrl),
        });
      } else {
        const infoHash = (item.infoHash || extractInfoHashFromMagnet(item.magnetUrl))?.toLowerCase();
        const magnetUrl =
          item.magnetUrl || (infoHash ? `magnet:?xt=urn:btih:${infoHash}` : undefined);
        if (!magnetUrl && !item.downloadUrl) continue;

        results.push({
          title,
          protocol: 'torrent',
          indexer: item.indexer ? `Prowlarr:${item.indexer}` : 'Prowlarr',
          downloadUrl: item.downloadUrl,
          magnetUrl,
          infoHash,
          sizeBytes: item.size ?? 0,
          pubDate: item.publishDate,
          seeders: item.seeders,
          resolution: info.resolution,
          codec: info.codec,
          isSplitScenes: info.isSplitScenes,
          matchScore,
          cacheHash: infoHash,
        });
      }
    }

    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

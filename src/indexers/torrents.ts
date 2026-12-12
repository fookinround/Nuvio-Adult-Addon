import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import { parseReleaseInfo, scoreCandidate } from './queryBuilder';

interface ApibayItem {
  id?: string;
  name?: string;
  info_hash?: string;
  seeders?: string | number;
  size?: string | number;
  added?: string;
}

interface KnabenHit {
  title?: string;
  hash?: string;
  bytes?: number;
  seeders?: number;
  cachedOrigin?: string;
  magnetUrl?: string;
  date?: string;
}

const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.bittor.pw:1337/announce',
];

function buildMagnet(infoHash: string, title: string): string {
  const tr = DEFAULT_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${infoHash.toLowerCase()}&dn=${encodeURIComponent(title)}${tr}`;
}

function normalizeTorrentQuery(query: string): string {
  return query
    .replace(/[.:_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function searchApibay(
  query: string,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const url = new URL('https://apibay.org/q.php');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('cat', '500'); // Adult / XXX

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0', Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as ApibayItem[];
    if (!Array.isArray(data)) return [];

    const results: IndexerResult[] = [];
    for (const item of data) {
      if (!item.id || item.id === '0') continue;
      const title = item.name?.trim();
      const infoHash = item.info_hash?.trim().toLowerCase();
      if (!title || !infoHash || infoHash === '0000000000000000000000000000000000000000') continue;

      const info = parseReleaseInfo(title);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(title, mediaItem);
      if (matchScore < 40) continue;

      const sizeBytes = Number.parseInt(String(item.size ?? '0'), 10) || 0;
      const seeders = Number.parseInt(String(item.seeders ?? '0'), 10) || 0;

      results.push({
        title,
        protocol: 'torrent',
        indexer: 'TPB',
        infoHash,
        magnetUrl: buildMagnet(infoHash, title),
        sizeBytes,
        seeders,
        resolution: info.resolution,
        codec: info.codec,
        container: info.container,
        isCompilation: info.isCompilation,
        matchScore,
        cacheHash: infoHash,
      });
    }

    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function searchKnaben(
  query: string,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  const releaseMs = mediaItem.date ? Date.parse(`${mediaItem.date.slice(0, 10)}T00:00:00Z`) : NaN;
  const isArchiveScene = !Number.isNaN(releaseMs) && Date.now() - releaseMs > 365 * 24 * 60 * 60 * 1000;

  try {
    const body: Record<string, unknown> = {
      query: cleanQ,
      size: 60,
      categories: [5000000], // XXX
      hide_unsafe: false,
    };
    if (!isArchiveScene) {
      body.order_by = 'seeders';
      body.order_direction = 'desc';
    }

    const res = await fetch('https://api.knaben.org/v1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as { hits?: KnabenHit[] };
    if (!Array.isArray(data.hits)) return [];

    const results: IndexerResult[] = [];
    for (const hit of data.hits) {
      const title = hit.title?.trim();
      const infoHash = hit.hash?.trim().toLowerCase();
      if (!title || !infoHash) continue;

      const info = parseReleaseInfo(title);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(title, mediaItem);
      if (matchScore < 40) continue;

      const origin = hit.cachedOrigin
        ? hit.cachedOrigin.replace(/\s*\(proxy\)/i, '').trim()
        : 'Knaben';

      results.push({
        title,
        protocol: 'torrent',
        indexer: `Knaben:${origin}`,
        infoHash,
        magnetUrl: hit.magnetUrl || buildMagnet(infoHash, title),
        sizeBytes: hit.bytes ?? 0,
        pubDate: hit.date,
        seeders: hit.seeders ?? 0,
        resolution: info.resolution,
        codec: info.codec,
        container: info.container,
        isCompilation: info.isCompilation,
        matchScore,
        cacheHash: infoHash,
      });
    }

    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

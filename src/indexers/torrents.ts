import { XMLParser } from 'fast-xml-parser';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import { getMinMatchScore, parseReleaseInfo, scoreCandidate } from './queryBuilder';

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

interface TorrentsCsvItem {
  infohash?: string;
  name?: string;
  size_bytes?: number;
  seeders?: number;
  created_unix?: number;
}

interface SukebeiRssItem {
  title?: string;
  pubDate?: string;
  'nyaa:infoHash'?: string;
  'nyaa:seeders'?: string | number;
  'nyaa:size'?: string;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
});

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

function parseHumanSizeToBytes(sizeStr?: string): number {
  if (!sizeStr) return 0;
  const m = sizeStr.trim().match(/^([\d.,]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)$/i);
  if (!m) return 0;
  const val = Number.parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unit = m[2].toLowerCase();
  const mult: Record<string, number> = {
    b: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  };
  return Math.round(val * (mult[unit] || 1));
}

export async function searchApibay(
  query: string,
  mediaItem: NormalizedMediaItem,
  timeoutMs = 5500
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const url = new URL('https://apibay.org/q.php');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('cat', '500'); // Adult / XXX

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
      if (matchScore < getMinMatchScore(mediaItem)) continue;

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
        isSplitScenes: info.isSplitScenes,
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
  mediaItem: NormalizedMediaItem,
  timeoutMs = 5500
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const releaseMs = mediaItem.date ? Date.parse(`${mediaItem.date.slice(0, 10)}T00:00:00Z`) : NaN;
  const isArchiveScene = !Number.isNaN(releaseMs) && Date.now() - releaseMs > 365 * 24 * 60 * 60 * 1000;
  const isMovie = mediaItem.kind === 'movie';

  try {
    const body: Record<string, unknown> = {
      query: cleanQ,
      size: 60,
      categories: isMovie ? [5000000, 2000000] : [5000000],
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

      const matchScore = scoreCandidate(title, mediaItem, isMovie ? { requireAdultContext: true } : undefined);
      if (matchScore < getMinMatchScore(mediaItem)) continue;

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
        isSplitScenes: info.isSplitScenes,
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

interface SolidTorrentHit {
  title?: string;
  infohash?: string;
  size?: number;
  swarm?: { seeders?: number };
  imported?: string;
}

/**
 * Searches SolidTorrents public JSON API (includes 1337x, TorrentGalaxy, LimeTorrents & XXX DHT).
 */
export async function searchSolidtorrents(
  query: string,
  mediaItem: NormalizedMediaItem,
  timeoutMs = 5500
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const url = new URL('https://solidtorrents.to/api/v1/search');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('category', 'xxx');
  url.searchParams.set('sort', 'seeders');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0', Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as { results?: SolidTorrentHit[] };
    if (!Array.isArray(data.results)) return [];

    const results: IndexerResult[] = [];
    for (const hit of data.results) {
      const title = hit.title?.trim();
      const infoHash = hit.infohash?.trim().toLowerCase();
      if (!title || !infoHash || infoHash.length < 32) continue;

      const info = parseReleaseInfo(title);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(title, mediaItem);
      if (matchScore < getMinMatchScore(mediaItem)) continue;

      results.push({
        title,
        protocol: 'torrent',
        indexer: 'SolidTorrents',
        infoHash,
        magnetUrl: buildMagnet(infoHash, title),
        sizeBytes: hit.size ?? 0,
        pubDate: hit.imported,
        seeders: hit.swarm?.seeders ?? 0,
        resolution: info.resolution,
        codec: info.codec,
        container: info.container,
        isCompilation: info.isCompilation,
        isSplitScenes: info.isSplitScenes,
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

/**
 * Searches Torrents-CSV open JSON index (not XXX-scoped, so requireAdultContext is ALWAYS enforced).
 */
export async function searchTorrentsCsv(
  query: string,
  mediaItem: NormalizedMediaItem,
  timeoutMs = 4500
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const url = new URL('https://torrents-csv.com/service/search');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('size', '25');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0', Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as { torrents?: TorrentsCsvItem[] };
    if (!Array.isArray(data.torrents)) return [];

    const results: IndexerResult[] = [];
    for (const item of data.torrents) {
      const title = item.name?.trim();
      const infoHash = item.infohash?.trim().toLowerCase();
      if (!title || !infoHash || infoHash.length < 32) continue;

      const info = parseReleaseInfo(title);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(title, mediaItem, { requireAdultContext: true });
      if (matchScore < getMinMatchScore(mediaItem)) continue;

      results.push({
        title,
        protocol: 'torrent',
        indexer: 'TorrentsCSV',
        infoHash,
        magnetUrl: buildMagnet(infoHash, title),
        sizeBytes: item.size_bytes ?? 0,
        pubDate: item.created_unix ? new Date(item.created_unix * 1000).toISOString() : undefined,
        seeders: item.seeders ?? 0,
        resolution: info.resolution,
        codec: info.codec,
        container: info.container,
        isCompilation: info.isCompilation,
        isSplitScenes: info.isSplitScenes,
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

export function parseSukebeiRssXml(xml: string, mediaItem: NormalizedMediaItem): IndexerResult[] {
  const parsed = xmlParser.parse(xml) as {
    rss?: { channel?: { item?: SukebeiRssItem | SukebeiRssItem[] } };
  };
  const rawItems = parsed?.rss?.channel?.item;
  if (!rawItems) return [];

  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const results: IndexerResult[] = [];

  for (const item of items) {
    const title = item.title?.trim();
    const infoHash = item['nyaa:infoHash']?.trim().toLowerCase();
    if (!title || !infoHash || infoHash.length < 32) continue;

    const info = parseReleaseInfo(title);
    if (info.isJunk) continue;

    const matchScore = scoreCandidate(title, mediaItem);
    if (matchScore < getMinMatchScore(mediaItem)) continue;

    const sizeBytes = parseHumanSizeToBytes(item['nyaa:size']);
    const seeders = Number.parseInt(String(item['nyaa:seeders'] ?? '0'), 10) || 0;

    results.push({
      title,
      protocol: 'torrent',
      indexer: 'Sukebei',
      infoHash,
      magnetUrl: buildMagnet(infoHash, title),
      sizeBytes,
      pubDate: item.pubDate,
      seeders,
      resolution: info.resolution,
      codec: info.codec,
      container: info.container,
      isCompilation: info.isCompilation,
      isSplitScenes: info.isSplitScenes,
      matchScore,
      cacheHash: infoHash,
    });
  }

  return results;
}

/**
 * Searches Sukebei.nyaa.si Real-Life Videos RSS (c=2_2) — strong for indie/ManyVids/Asian-mature/JAV.
 */
export async function searchSukebei(
  query: string,
  mediaItem: NormalizedMediaItem,
  timeoutMs = 5000
): Promise<IndexerResult[]> {
  const cleanQ = normalizeTorrentQuery(query);
  if (cleanQ.length < 3) return [];

  const url = new URL('https://sukebei.nyaa.si/');
  url.searchParams.set('page', 'rss');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('c', '2_2');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'NuvioAdultAddon/1.0',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseSukebeiRssXml(xml, mediaItem);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

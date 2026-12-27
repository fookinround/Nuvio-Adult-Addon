import { XMLParser } from 'fast-xml-parser';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import { md5Hex } from '../utils/crypto';
import { getMinMatchScore, parseReleaseInfo, scoreCandidate } from './queryBuilder';

export interface NewznabIndexerConfig {
  name: string;
  baseUrl: string;
  apiKey: string;
  categories?: string;
  limit?: number;
}

interface NewznabAttr {
  '@_name'?: string;
  '@_value'?: string;
}

interface NewznabItemRaw {
  title?: string;
  link?: string;
  pubDate?: string;
  enclosure?: {
    '@_url'?: string;
    '@_length'?: string | number;
  };
  'newznab:attr'?: NewznabAttr | NewznabAttr[];
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
});

function extractAttr(attrs: NewznabAttr | NewznabAttr[] | undefined, name: string): string | undefined {
  if (!attrs) return undefined;
  const list = Array.isArray(attrs) ? attrs : [attrs];
  const found = list.find((a) => a['@_name']?.toLowerCase() === name.toLowerCase());
  return found?.['@_value'];
}

export function parseNewznabXml(
  xml: string,
  indexerName: string,
  mediaItem: NormalizedMediaItem
): IndexerResult[] {
  const parsed = xmlParser.parse(xml) as {
    rss?: { channel?: { item?: NewznabItemRaw | NewznabItemRaw[] } };
  };
  const rawItems = parsed?.rss?.channel?.item;
  if (!rawItems) return [];

  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const results: IndexerResult[] = [];

  for (const item of items) {
    const title = item.title?.trim();
    const downloadUrl = item.enclosure?.['@_url'] || item.link;
    if (!title || !downloadUrl) continue;

    const info = parseReleaseInfo(title);
    if (info.isJunk) continue;

    // Skip passworded NZBs if indexer reports password=1
    const passwordFlag = extractAttr(item['newznab:attr'], 'password');
    if (passwordFlag === '1' || passwordFlag === 'true') continue;

    const sizeStr =
      extractAttr(item['newznab:attr'], 'size') ||
      (item.enclosure?.['@_length'] !== undefined ? String(item.enclosure['@_length']) : '0');
    const sizeBytes = Number.parseInt(sizeStr, 10) || 0;

    const matchScore = scoreCandidate(title, mediaItem);
    if (matchScore < getMinMatchScore(mediaItem)) continue;

    results.push({
      title,
      protocol: 'usenet',
      indexer: indexerName,
      downloadUrl,
      sizeBytes,
      pubDate: item.pubDate,
      resolution: info.resolution,
      codec: info.codec,
      container: info.container,
      isCompilation: info.isCompilation,
      isSplitScenes: info.isSplitScenes,
      matchScore,
      cacheHash: md5Hex(downloadUrl),
    });
  }

  return results;
}

export async function searchNewznab(
  indexer: NewznabIndexerConfig,
  query: string,
  mediaItem: NormalizedMediaItem
): Promise<IndexerResult[]> {
  if (!indexer.baseUrl || !indexer.apiKey) return [];

  const cleanQ = query.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleanQ.length < 3) return [];

  const url = new URL(indexer.baseUrl);
  url.searchParams.set('t', 'search');
  url.searchParams.set('cat', indexer.categories || '6000');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('apikey', indexer.apiKey);
  url.searchParams.set('limit', String(indexer.limit ?? 35));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseNewznabXml(xml, indexer.name, mediaItem);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

import { XMLParser } from 'fast-xml-parser';
import type { ResolvedConfig } from '../types/config';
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

export interface RawNewznabFeedItem {
  title: string;
  downloadUrl: string;
  sizeBytes: number;
  pubDate?: string;
  category?: string;
  indexer: string;
}

interface NewznabAttr {
  '@_name'?: string;
  '@_value'?: string;
}

interface NewznabItemRaw {
  title?: string;
  link?: string;
  pubDate?: string;
  category?: string | string[];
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

const COOLDOWN_TTL_MS = 10 * 60 * 1000;
const NEWZNAB_COOLDOWNS = new Map<string, number>();
const NEWZNAB_STATUS = new Map<string, { status: string; updatedAt: number }>();
const COOLDOWN_ERROR_CODES = new Set(['100', '101', '102', '429']);

export function resetNewznabCooldownsForTest(): void {
  NEWZNAB_COOLDOWNS.clear();
  NEWZNAB_STATUS.clear();
}

export function getNewznabIndexerStatus(baseUrl: string): string {
  const key = baseUrl.toLowerCase();
  if (isIndexerInCooldown(baseUrl)) {
    return NEWZNAB_STATUS.get(key)?.status || 'cooldown';
  }
  return NEWZNAB_STATUS.get(key)?.status || 'unknown';
}

function recordIndexerStatus(baseUrl: string, status: string): void {
  NEWZNAB_STATUS.set(baseUrl.toLowerCase(), { status, updatedAt: Date.now() });
}

function isIndexerInCooldown(baseUrl: string): boolean {
  const key = baseUrl.toLowerCase();
  const until = NEWZNAB_COOLDOWNS.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    NEWZNAB_COOLDOWNS.delete(key);
    return false;
  }
  return true;
}

function markIndexerCooldown(baseUrl: string, reason = 'cooldown'): void {
  NEWZNAB_COOLDOWNS.set(baseUrl.toLowerCase(), Date.now() + COOLDOWN_TTL_MS);
  recordIndexerStatus(baseUrl, reason);
}

function detectNewznabErrorCode(xml: string): string | null {
  const errMatch = xml.match(/<error\b[^>]*\bcode=["']?(\d+)["']?/i);
  return errMatch ? errMatch[1] : null;
}

function detectNewznabCooldownError(xml: string): boolean {
  const code = detectNewznabErrorCode(xml);
  return Boolean(code && COOLDOWN_ERROR_CODES.has(code));
}

/**
 * Ordered multi-Newznab list:
 * 1. NZBFinder (1-year paid core)
 * 2. NinjaCentral (complementary unique adult hits)
 * 3. Any entries in EXTRA_NEWZNAB_INDEXERS secret
 * 4. Treasure Maps (gracefully cooled down on credential error)
 */
export function getConfiguredNewznabIndexers(config: ResolvedConfig): NewznabIndexerConfig[] {
  const list: NewznabIndexerConfig[] = [];
  if (config.nzbfinderUrl && config.nzbfinderApiKey) {
    list.push({
      name: 'NZBFinder',
      baseUrl: config.nzbfinderUrl,
      apiKey: config.nzbfinderApiKey,
    });
  }
  if (config.ninjacentralUrl && config.ninjacentralApiKey) {
    list.push({
      name: 'NinjaCentral',
      baseUrl: config.ninjacentralUrl,
      apiKey: config.ninjacentralApiKey,
    });
  }
  for (const extra of config.extraNewznabIndexers || []) {
    if (extra.url && extra.apiKey) {
      list.push({
        name: extra.name,
        baseUrl: extra.url,
        apiKey: extra.apiKey,
        categories: extra.categories,
      });
    }
  }
  if (config.treasuremapsUrl && config.treasuremapsApiKey) {
    list.push({
      name: 'Treasure Maps',
      baseUrl: config.treasuremapsUrl,
      apiKey: config.treasuremapsApiKey,
    });
  }
  return list;
}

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
  if (/<error\b/i.test(xml)) return [];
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

export function parseRawNewznabFeedXml(xml: string, indexerName: string): RawNewznabFeedItem[] {
  if (/<error\b/i.test(xml)) return [];
  const parsed = xmlParser.parse(xml) as {
    rss?: { channel?: { item?: NewznabItemRaw | NewznabItemRaw[] } };
  };
  const rawItems = parsed?.rss?.channel?.item;
  if (!rawItems) return [];

  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const results: RawNewznabFeedItem[] = [];

  for (const item of items) {
    const title = item.title?.trim();
    const downloadUrl = item.enclosure?.['@_url'] || item.link;
    if (!title || !downloadUrl) continue;

    const passwordFlag = extractAttr(item['newznab:attr'], 'password');
    if (passwordFlag === '1' || passwordFlag === 'true') continue;

    const sizeStr =
      extractAttr(item['newznab:attr'], 'size') ||
      (item.enclosure?.['@_length'] !== undefined ? String(item.enclosure['@_length']) : '0');
    const sizeBytes = Number.parseInt(sizeStr, 10) || 0;
    const category = Array.isArray(item.category) ? item.category.join(', ') : item.category;

    results.push({
      title,
      downloadUrl,
      sizeBytes,
      pubDate: item.pubDate,
      category,
      indexer: indexerName,
    });
  }

  return results;
}

export async function fetchLatestNewznabFeed(
  indexer: NewznabIndexerConfig,
  opts: {
    query?: string;
    categories?: string;
    limit?: number;
    offset?: number;
    timeoutMs?: number;
    bypassCooldown?: boolean;
  } = {}
): Promise<RawNewznabFeedItem[]> {
  if (!indexer.baseUrl || !indexer.apiKey) return [];
  if (!opts.bypassCooldown && isIndexerInCooldown(indexer.baseUrl)) return [];

  const url = new URL(indexer.baseUrl);
  url.searchParams.set('t', 'search');
  url.searchParams.set('cat', opts.categories || indexer.categories || '6000');
  url.searchParams.set('apikey', indexer.apiKey);
  url.searchParams.set('limit', String(opts.limit ?? 40));
  if (opts.offset && opts.offset > 0) {
    url.searchParams.set('offset', String(opts.offset));
  }
  const cleanQ = opts.query?.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleanQ) {
    url.searchParams.set('q', cleanQ);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 6000);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0' },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      markIndexerCooldown(indexer.baseUrl, `http_${res.status}`);
      return [];
    }
    if (!res.ok) {
      recordIndexerStatus(indexer.baseUrl, `http_${res.status}`);
      return [];
    }
    const xml = await res.text();
    const errCode = detectNewznabErrorCode(xml);
    if (errCode) {
      if (COOLDOWN_ERROR_CODES.has(errCode)) {
        markIndexerCooldown(indexer.baseUrl, `xml_err_${errCode}`);
      } else {
        recordIndexerStatus(indexer.baseUrl, `xml_err_${errCode}`);
      }
      return [];
    }
    const parsed = parseRawNewznabFeedXml(xml, indexer.name);
    recordIndexerStatus(indexer.baseUrl, `ok_${parsed.length}`);
    return parsed;
  } catch (err) {
    recordIndexerStatus(indexer.baseUrl, err instanceof Error ? err.name : 'fetch_error');
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function searchNewznab(
  indexer: NewznabIndexerConfig,
  query: string,
  mediaItem: NormalizedMediaItem,
  timeoutMs = 5500
): Promise<IndexerResult[]> {
  if (!indexer.baseUrl || !indexer.apiKey) return [];
  if (isIndexerInCooldown(indexer.baseUrl)) return [];

  const cleanQ = query.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleanQ.length < 3) return [];

  const url = new URL(indexer.baseUrl);
  url.searchParams.set('t', 'search');
  url.searchParams.set('cat', indexer.categories || '6000');
  url.searchParams.set('q', cleanQ);
  url.searchParams.set('apikey', indexer.apiKey);
  url.searchParams.set('limit', String(indexer.limit ?? 35));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'NuvioAdultAddon/1.0' },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      markIndexerCooldown(indexer.baseUrl);
      return [];
    }
    if (!res.ok) return [];
    const xml = await res.text();
    if (detectNewznabCooldownError(xml)) {
      markIndexerCooldown(indexer.baseUrl);
      return [];
    }
    return parseNewznabXml(xml, indexer.name, mediaItem);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

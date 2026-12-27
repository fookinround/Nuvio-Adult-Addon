import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import { getMinMatchScore, parseReleaseInfo, scoreCandidate } from './queryBuilder';

interface EasynewsItemRaw {
  '0'?: string; // hash
  '4'?: string; // formatted size
  '10'?: string; // filename
  '11'?: string; // ext (.mp4, .mkv)
  '14'?: string; // runtime
  rawSize?: number;
  fullres?: string;
  sig?: string;
  passwd?: boolean;
  virus?: boolean;
  type?: string;
}

interface EasynewsSearchResponse {
  downURL?: string;
  dlFarm?: string;
  dlPort?: number | string;
  data?: EasynewsItemRaw[];
}

export function buildBasicAuthHeader(username: string, password: string): string {
  const raw = `${username.trim()}:${password.trim()}`;
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

function resolutionFromEasynews(fullres?: string, title?: string): IndexerResult['resolution'] {
  if (fullres) {
    const match = fullres.match(/(\d+)\s*x\s*(\d+)/i);
    if (match) {
      const h = Number.parseInt(match[2], 10);
      if (h >= 1800) return '2160p';
      if (h >= 1000) return '1080p';
      if (h >= 680) return '720p';
    }
  }
  return parseReleaseInfo(title || '').resolution;
}

function normalizeEasynewsQuery(query: string): string {
  return query
    .replace(/[.:_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const EASYNEWS_PINNED_FARM = 'lax' as const;

export function buildEasynewsDownloadUrl(
  downURL: string,
  dlPort: number | string,
  hash: string,
  ext: string,
  filename: string,
  sig: string
): string {
  const encodedName = encodeURIComponent(`${filename}${ext}`);
  return `${downURL}/${EASYNEWS_PINNED_FARM}/${dlPort}/${hash}${ext}/${encodedName}?sig=${encodeURIComponent(sig)}`;
}

/**
 * Strictly enforces LA / US West Coast (lax) on any Easynews redirect URL.
 * If Easynews ever redirects to US East (iad) or Europe (ams/fra), rewrites the farm prefix to lax-dl-.
 */
export function enforceLaxHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (/^[a-z0-9]+-dl-(\d+)\.easynews\.com$/i.test(parsed.hostname)) {
      parsed.hostname = parsed.hostname.replace(
        /^[a-z0-9]+-dl-(\d+)\.easynews\.com$/i,
        `${EASYNEWS_PINNED_FARM}-dl-$1.easynews.com`
      );
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export async function searchEasynews(opts: {
  username: string;
  password: string;
  query: string;
  mediaItem: NormalizedMediaItem;
  timeoutMs?: number;
}): Promise<IndexerResult[]> {
  if (!opts.username || !opts.password) return [];
  const cleanQ = normalizeEasynewsQuery(opts.query);
  if (cleanQ.length < 3) return [];

  // Recent scenes (<= 12 months) benefit from newest-first (dtime); archive scenes (2012-2024) need relevance sort
  const releaseMs = opts.mediaItem.date ? Date.parse(`${opts.mediaItem.date.slice(0, 10)}T00:00:00Z`) : NaN;
  const isArchiveScene = !Number.isNaN(releaseMs) && Date.now() - releaseMs > 365 * 24 * 60 * 60 * 1000;

  const url = new URL('https://members.easynews.com/2.0/search/solr-search/');
  url.searchParams.set('fly', '2');
  url.searchParams.set('gps', cleanQ);
  url.searchParams.set('fex', 'mp4,mkv,mov,avi,webm');
  url.searchParams.set('st', 'adv');
  url.searchParams.set('sb', '1');
  url.searchParams.set('s1', isArchiveScene ? 'relevance' : 'dtime');
  url.searchParams.set('s1d', '-');
  url.searchParams.set('pby', '60');
  url.searchParams.set('pno', '1');
  url.searchParams.set('safeO', '0'); // Disable safe search for adult scenes
  url.searchParams.set('u', '1');
  url.searchParams.set('vv', '1');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5500);

  try {
    const res = await fetch(url.toString(), {
      headers: {
        Authorization: buildBasicAuthHeader(opts.username, opts.password),
        Accept: 'application/json',
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];

    const json = (await res.json()) as EasynewsSearchResponse;
    if (!json.downURL || !Array.isArray(json.data)) return [];

    // Strictly pin Easynews to LA / US West Coast (lax) for direct Pacific route to Australia
    const dlPort = json.dlPort || 443;
    const results: IndexerResult[] = [];

    for (const item of json.data) {
      if (item.passwd || item.virus) continue;
      const hash = item['0'];
      const filename = item['10']?.trim();
      const ext = (item['11'] || '.mp4').toLowerCase();
      const sig = item.sig;
      if (!hash || !filename || !sig) continue;

      const info = parseReleaseInfo(`${filename}${ext}`);
      if (info.isJunk) continue;

      const matchScore = scoreCandidate(filename, opts.mediaItem, {
        requireAdultContext: opts.mediaItem.kind === 'movie',
      });
      if (matchScore < getMinMatchScore(opts.mediaItem)) continue;

      const sizeBytes = typeof item.rawSize === 'number' ? item.rawSize : 0;
      const resolution = resolutionFromEasynews(item.fullres, filename);
      const container: IndexerResult['container'] =
        ext === '.mp4' || ext === '.m4v' || ext === '.mov'
          ? 'mp4'
          : ext === '.mkv'
            ? 'mkv'
            : 'other';
      const downloadUrl = buildEasynewsDownloadUrl(json.downURL, dlPort, hash, ext, filename, sig);

      results.push({
        title: `${filename}${ext}`,
        protocol: 'easynews',
        indexer: 'Easynews',
        downloadUrl,
        sizeBytes,
        resolution,
        codec: info.codec,
        container,
        isCompilation: info.isCompilation,
        isSplitScenes: info.isSplitScenes,
        matchScore,
        cached: true, // Easynews streams directly over HTTPS without pre-downloading
        cacheHash: hash,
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
 * Resolves an Easynews download URL into a pre-authenticated direct CDN URL (via Easynews's 302 redirect)
 * so Nuvio/Stremio players can stream immediately without needing Basic Auth headers.
 * Strictly enforces LA / US West (lax) host on the resulting redirect.
 */
export async function resolveEasynewsDirectUrl(
  downloadUrl: string,
  username: string,
  password: string
): Promise<string> {
  try {
    const res = await fetch(downloadUrl, {
      method: 'HEAD',
      headers: {
        Authorization: buildBasicAuthHeader(username, password),
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      redirect: 'manual',
    });
    const loc = res.headers.get('location');
    if (loc && (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307)) {
      return enforceLaxHost(loc);
    }
  } catch {
    // Fall back to authenticated URL below
  }

  // Fallback: embed Basic Auth credentials in URL if Easynews did not issue a signed CDN redirect
  const parsed = new URL(downloadUrl);
  parsed.username = username.trim();
  parsed.password = password.trim();
  return enforceLaxHost(parsed.toString());
}

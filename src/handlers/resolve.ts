import { pickRdLink, RealDebridClient } from '../debrid/realdebrid';
import {
  isDownloadFailed,
  isDownloadReady,
  pickMainVideoFile,
  TorBoxClient,
} from '../debrid/torbox';
import { resolveEasynewsDirectUrl } from '../indexers/easynews';
import type { ResolvedConfig } from '../types/config';
import { md5Hex, verifyPayload } from '../utils/crypto';
import type { ResolveTokenPayload } from './stream';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RESOLVED_CACHE_ORIGIN = 'https://cache.nuvio-adult.internal/v2-resolved/';
const RESOLVED_CACHE_TTL_SECONDS = 900; // 15 min local PoP cache for TorBox/RD direct CDN URLs
const EASYNEWS_RESOLVED_TTL_SECONDS = 480; // 8 min local PoP cache for LAX-enforced Easynews redirects
const L1_RESOLVED_TTL_MS = 10 * 60 * 1000; // 10 min in-isolate memory cache (<1ms)
const l1ResolvedCache = new Map<string, { url: string; exp: number }>();

export function resetResolvedUrlCacheForTest(): void {
  l1ResolvedCache.clear();
}

function buildResolvedCacheKey(protocol: string, payload: ResolveTokenPayload): string {
  const source = payload.torboxId
    ? `tbid:${payload.torboxId}:f:${payload.fileId ?? 'auto'}`
    : payload.magnet || payload.url || payload.title;
  return `${protocol}/${md5Hex(`${protocol}:${source}`)}`;
}

async function readResolvedUrlCache(key: string): Promise<string | null> {
  const now = Date.now();
  const mem = l1ResolvedCache.get(key);
  if (mem && now < mem.exp) {
    return mem.url;
  }
  if (mem) l1ResolvedCache.delete(key);
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (!cache) return null;
    const hit = await cache.match(new Request(`${RESOLVED_CACHE_ORIGIN}${key}`));
    if (!hit) return null;
    const url = (await hit.text()).trim();
    if (/^https?:\/\//i.test(url)) {
      l1ResolvedCache.set(key, { url, exp: now + L1_RESOLVED_TTL_MS });
      return url;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeResolvedUrlCache(
  key: string,
  cdnUrl: string,
  ttlSeconds = RESOLVED_CACHE_TTL_SECONDS
): Promise<void> {
  if (!/^https?:\/\//i.test(cdnUrl)) return;
  if (l1ResolvedCache.size > 500) {
    const firstKey = l1ResolvedCache.keys().next().value;
    if (firstKey) l1ResolvedCache.delete(firstKey);
  }
  l1ResolvedCache.set(key, { url: cdnUrl, exp: Date.now() + Math.min(ttlSeconds * 1000, L1_RESOLVED_TTL_MS) });
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (!cache) return;
    await cache.put(
      new Request(`${RESOLVED_CACHE_ORIGIN}${key}`),
      new Response(cdnUrl, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': `public, max-age=${ttlSeconds}`,
        },
      })
    );
  } catch {
    // Non-fatal
  }
}

/**
 * Quietly resolves an Easynews LAX redirect URL in background (strictly preserving enforceLaxHost).
 */
export async function preResolveEasynewsStream(
  config: ResolvedConfig,
  payload: ResolveTokenPayload
): Promise<void> {
  try {
    if (payload.protocol !== 'easynews' || !payload.url) return;
    if (!config.easynewsUsername || !config.easynewsPassword) return;
    const cacheKey = buildResolvedCacheKey('easynews', payload);
    const existing = await readResolvedUrlCache(cacheKey);
    if (existing) return;
    const directUrl = await resolveEasynewsDirectUrl(
      payload.url,
      config.easynewsUsername,
      config.easynewsPassword
    );
    if (directUrl) {
      await writeResolvedUrlCache(cacheKey, directUrl, EASYNEWS_RESOLVED_TTL_SECONDS);
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Quietly resolves a cached TorBox torrent/usenet item to its direct CDN URL in the background
 * (via waitUntil) so tapping Play 1-2s later redirects in < 25ms instead of waiting ~1.5s.
 */
export async function preResolveTorboxStream(
  config: ResolvedConfig,
  payload: ResolveTokenPayload,
  userIp?: string
): Promise<void> {
  try {
    if (payload.protocol !== 'torrent' && payload.protocol !== 'usenet') return;
    const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
    if (!torbox.isConfigured) return;

    const cacheKey = buildResolvedCacheKey(payload.protocol, payload);
    const existing = await readResolvedUrlCache(cacheKey);
    if (existing) return;

    // Zero-mylist fast path: direct redirect=true when both torboxId and fileId are known
    if (payload.torboxId && payload.fileId) {
      const cdnUrl = await torbox.requestDirectRedirectUrl(
        payload.protocol,
        payload.torboxId,
        payload.fileId,
        userIp
      );
      if (cdnUrl) {
        await writeResolvedUrlCache(cacheKey, cdnUrl);
      }
      return;
    }

    let downloadId: number | undefined = payload.torboxId;
    if (!downloadId) {
      if (payload.protocol === 'usenet') {
        if (!payload.url) return;
        const existingList = await torbox.getUsenetList(true).catch(() => []);
        const normTarget = payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 60);
        const found = existingList.find((item) => {
          const normName = (item.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
          return normTarget.length >= 10 && normName.includes(normTarget);
        });
        downloadId = found ? found.id : await torbox.createUsenetDownload(payload.url, payload.title);
      } else {
        const magnet = payload.magnet || payload.url;
        if (!magnet) return;
        downloadId = await torbox.createTorrent(magnet);
      }
    }

    if (!downloadId) return;

    const item =
      payload.protocol === 'usenet'
        ? await torbox.getUsenetById(downloadId, true).catch(() => null)
        : await torbox.getTorrentById(downloadId, true).catch(() => null);
    if (!item || !isDownloadReady(item)) return;

    const videoFile = pickMainVideoFile(item.files, payload.matchHint);
    if (!videoFile) return;

    const cdnUrl = await torbox.requestDirectRedirectUrl(
      payload.protocol,
      downloadId,
      videoFile.id,
      userIp
    );
    if (cdnUrl) {
      await writeResolvedUrlCache(cacheKey, cdnUrl);
    }
  } catch {
    // Non-fatal background pre-resolve
  }
}

export interface ResolveResult {
  status: number;
  redirectUrl?: string;
  message?: string;
  payload?: ResolveTokenPayload;
}

export async function handleResolve(opts: {
  config: ResolvedConfig;
  protocol: string;
  token: string;
  requestUrl: string;
  userIp?: string;
  existingId?: string;
  hop?: number;
  pollDelayMs?: number;
  maxPolls?: number;
}): Promise<ResolveResult> {
  const { config, protocol, token, requestUrl } = opts;

  if (
    protocol !== 'usenet' &&
    protocol !== 'torrent' &&
    protocol !== 'rd' &&
    protocol !== 'easynews'
  ) {
    return { status: 400, message: 'Unsupported protocol' };
  }

  const payload = await verifyPayload<ResolveTokenPayload>(token, config.signingSecret);
  if (!payload || payload.protocol !== protocol) {
    return { status: 403, message: 'Invalid or tampered resolve token' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) {
    return { status: 410, message: 'Stream link expired — please refresh streams' };
  }

  const cacheKey = buildResolvedCacheKey(protocol, payload);

  // Easynews instant HTTPS redirect (strictly LAX-enforced, cached locally for 8 min)
  if (protocol === 'easynews') {
    if (!config.easynewsUsername || !config.easynewsPassword) {
      return { status: 503, message: 'Easynews credentials are not configured' };
    }
    if (!payload.url) return { status: 400, message: 'Missing Easynews URL' };
    const cachedEnUrl = await readResolvedUrlCache(cacheKey);
    if (cachedEnUrl) {
      return { status: 302, redirectUrl: cachedEnUrl, payload };
    }
    const directUrl = await resolveEasynewsDirectUrl(
      payload.url,
      config.easynewsUsername,
      config.easynewsPassword
    );
    await writeResolvedUrlCache(cacheKey, directUrl, EASYNEWS_RESOLVED_TTL_SECONDS);
    return { status: 302, redirectUrl: directUrl, payload };
  }

  // Fast path: return pre-resolved TorBox/Real-Debrid CDN URL in < 20ms from L1/L2 cache
  if (!opts.existingId) {
    const cachedCdnUrl = await readResolvedUrlCache(cacheKey);
    if (cachedCdnUrl) {
      return { status: 302, redirectUrl: cachedCdnUrl, payload };
    }
  }

  const maxPolls = opts.maxPolls ?? 6;
  const pollDelayMs = opts.pollDelayMs ?? 1000;
  const hop = opts.hop ?? 0;

  // Real-Debrid torrent resolution
  if (protocol === 'rd') {
    const rd = new RealDebridClient(config.realDebridBaseUrl, config.realDebridApiKey);
    if (!rd.isConfigured) {
      return { status: 503, message: 'Real-Debrid API key is not configured' };
    }

    try {
      let rdId = opts.existingId;
      if (!rdId) {
        if (!payload.magnet) return { status: 400, message: 'Missing magnet link' };
        rdId = await rd.addMagnet(payload.magnet);
        await rd.selectFiles(rdId, 'all');
      }

      for (let attempt = 0; attempt < maxPolls; attempt++) {
        const info = await rd.getTorrentInfo(rdId);
        if (info.status === 'downloaded' && info.links && info.links.length > 0) {
          const pickedLink = pickRdLink(info, payload.matchHint);
          if (!pickedLink) {
            return { status: 502, message: 'Real-Debrid returned no playable file link' };
          }
          const directUrl = await rd.unrestrictLink(pickedLink);
          await writeResolvedUrlCache(cacheKey, directUrl);
          return { status: 302, redirectUrl: directUrl, payload };
        }
        if (['magnet_error', 'error', 'virus', 'dead'].includes(info.status)) {
          return { status: 502, message: `Real-Debrid torrent failed (${info.status})` };
        }
        if (attempt < maxPolls - 1 && pollDelayMs > 0) {
          await sleep(pollDelayMs);
        }
      }

      if (hop < 4) {
        const nextUrl = new URL(requestUrl);
        nextUrl.searchParams.set('id', rdId);
        nextUrl.searchParams.set('hop', String(hop + 1));
        return { status: 302, redirectUrl: nextUrl.toString() };
      }

      return {
        status: 202,
        message: 'Real-Debrid is still caching this torrent. Please click play again in ~20 seconds.',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to resolve via Real-Debrid';
      return { status: 502, message };
    }
  }

  // TorBox Usenet / Torrent resolution
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  if (!torbox.isConfigured) {
    return { status: 503, message: 'TorBox API key is not configured' };
  }

  let downloadId = opts.existingId
    ? Number.parseInt(opts.existingId, 10) || undefined
    : payload.torboxId;
  try {
    // Zero-mylist fast path: direct redirect=true when both torboxId and fileId are known
    if (!opts.existingId && payload.torboxId && payload.fileId) {
      const cdnUrl = await torbox.requestDirectRedirectUrl(
        protocol,
        payload.torboxId,
        payload.fileId,
        opts.userIp
      );
      await writeResolvedUrlCache(cacheKey, cdnUrl);
      return { status: 302, redirectUrl: cdnUrl, payload };
    }

    if (!downloadId) {
      if (protocol === 'usenet') {
        if (!payload.url) return { status: 400, message: 'Missing NZB URL' };
        // Reuse an existing matching Usenet download on TorBox instead of re-downloading
        const existingList = await torbox.getUsenetList(true);
        const normTarget = payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 60);
        const existing = existingList.find((item) => {
          const normName = (item.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
          return normTarget.length >= 10 && normName.includes(normTarget);
        });
        if (existing) {
          downloadId = existing.id;
        } else {
          downloadId = await torbox.createUsenetDownload(payload.url, payload.title);
        }
      } else {
        const magnet = payload.magnet || payload.url;
        if (!magnet) return { status: 400, message: 'Missing magnet or torrent URL' };
        downloadId = await torbox.createTorrent(magnet);
      }
    }

    for (let attempt = 0; attempt < maxPolls; attempt++) {
      let item =
        protocol === 'usenet'
          ? await torbox.getUsenetById(downloadId, true).catch(() => null)
          : await torbox.getTorrentById(downloadId, true).catch(() => null);

      if (!item) {
        const list =
          protocol === 'usenet'
            ? await torbox.getUsenetList(true)
            : await torbox.getTorrentList(true);
        item = list.find((entry) => entry.id === downloadId) ?? null;
      }

      if (item && isDownloadReady(item)) {
        const videoFile = pickMainVideoFile(item.files, payload.matchHint);
        if (videoFile) {
          const cdnUrl = await torbox.requestDirectRedirectUrl(
            protocol,
            downloadId,
            videoFile.id,
            opts.userIp
          );
          await writeResolvedUrlCache(cacheKey, cdnUrl);
          return { status: 302, redirectUrl: cdnUrl, payload };
        }
      }
      if (item && isDownloadFailed(item)) {
        return {
          status: 502,
          message: 'TorBox download failed (incomplete/damaged release) — try another link',
        };
      }

      if (attempt < maxPolls - 1 && pollDelayMs > 0) {
        await sleep(pollDelayMs);
      }
    }

    if (hop < 5) {
      const nextUrl = new URL(requestUrl);
      nextUrl.searchParams.set('id', String(downloadId));
      nextUrl.searchParams.set('hop', String(hop + 1));
      return { status: 302, redirectUrl: nextUrl.toString() };
    }

    return {
      status: 202,
      message:
        'TorBox is still downloading/extracting this release. Click play again in ~15 seconds to resume instantly.',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to resolve stream via TorBox';
    return { status: 502, message };
  }
}

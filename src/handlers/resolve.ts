import { pickRdVideoFile, RealDebridClient } from '../debrid/realdebrid';
import { isDownloadReady, pickMainVideoFile, TorBoxClient } from '../debrid/torbox';
import { resolveEasynewsDirectUrl } from '../indexers/easynews';
import type { ResolvedConfig } from '../types/config';
import { verifyPayload } from '../utils/crypto';
import type { ResolveTokenPayload } from './stream';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  // Easynews instant HTTPS redirect
  if (protocol === 'easynews') {
    if (!config.easynewsUsername || !config.easynewsPassword) {
      return { status: 503, message: 'Easynews credentials are not configured' };
    }
    if (!payload.url) return { status: 400, message: 'Missing Easynews URL' };
    const directUrl = await resolveEasynewsDirectUrl(
      payload.url,
      config.easynewsUsername,
      config.easynewsPassword
    );
    return { status: 302, redirectUrl: directUrl, payload };
  }

  const maxPolls = opts.maxPolls ?? 6;
  const pollDelayMs = opts.pollDelayMs ?? 1500;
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
        const initialInfo = await rd.getTorrentInfo(rdId);
        const videoFile = pickRdVideoFile(initialInfo.files);
        await rd.selectFiles(rdId, videoFile ? String(videoFile.id) : 'all');
      }

      for (let attempt = 0; attempt < maxPolls; attempt++) {
        const info = await rd.getTorrentInfo(rdId);
        if (info.status === 'downloaded' && info.links && info.links.length > 0) {
          const directUrl = await rd.unrestrictLink(info.links[0]);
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

  let downloadId = opts.existingId ? Number.parseInt(opts.existingId, 10) || undefined : undefined;
  try {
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
      const list =
        protocol === 'usenet'
          ? await torbox.getUsenetList(true)
          : await torbox.getTorrentList(true);

      const item = list.find((entry) => entry.id === downloadId);
      if (item && isDownloadReady(item)) {
        const videoFile = pickMainVideoFile(item.files);
        if (videoFile) {
          const cdnUrl =
            protocol === 'usenet'
              ? await torbox.requestUsenetDownloadLink(downloadId, videoFile.id)
              : await torbox.requestTorrentDownloadLink(downloadId, videoFile.id);
          return { status: 302, redirectUrl: cdnUrl, payload };
        }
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

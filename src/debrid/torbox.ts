import { md5Hex } from '../utils/crypto';

export interface TorBoxFile {
  id: number;
  name: string;
  short_name?: string;
  size: number;
}

export interface TorBoxDownloadItem {
  id: number;
  hash?: string;
  name: string;
  download_state?: string;
  download_finished?: boolean;
  cached?: boolean;
  progress?: number;
  size?: number;
  updated_at?: string;
  created_at?: string;
  files?: TorBoxFile[];
}

export interface TorBoxCloudItem {
  id: number;
  fileId?: number;
  protocol: 'usenet' | 'torrent';
  name: string;
  sizeBytes: number;
  hash?: string;
  files?: TorBoxFile[];
  updatedAt?: string;
}

interface TorBoxEnvelope<T> {
  success: boolean;
  error?: string | null;
  detail?: string;
  data: T;
}

const VIDEO_EXT_REGEX = /\.(mp4|mkv|mov|avi|webm|m4v|wmv|ts|flv)$/i;
const SKIP_CLIP_REGEX = /\b(sample|trailer|teaser|preview)\b/i;

function tokenizeForHint(str: string): string[] {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2 || /^\d+$/.test(w));
}

export function pickMainVideoFile(files?: TorBoxFile[], matchHint?: string): TorBoxFile | null {
  if (!files || files.length === 0) return null;

  const videoFiles = files.filter((f) => VIDEO_EXT_REGEX.test(f.name || f.short_name || ''));
  const candidates = videoFiles.length > 0 ? videoFiles : files;

  const nonSample = candidates.filter((f) => !SKIP_CLIP_REGEX.test(f.name || f.short_name || ''));
  const pool = nonSample.length > 0 ? nonSample : candidates;

  if (pool.length > 1 && matchHint) {
    const hintTokens = Array.from(new Set(tokenizeForHint(matchHint)));
    if (hintTokens.length > 0) {
      let bestFile: TorBoxFile | null = null;
      let bestHits = 0;
      for (const f of pool) {
        const fileWordSet = new Set(tokenizeForHint(f.name || f.short_name || ''));
        const hits = hintTokens.filter((t) => fileWordSet.has(t)).length;
        if (
          hits > bestHits ||
          (hits === bestHits && bestFile && f.size > bestFile.size)
        ) {
          bestHits = hits;
          bestFile = f;
        }
      }
      if (bestFile && bestHits >= 2) {
        return bestFile;
      }
    }
  }

  return pool.reduce((best, cur) => (cur.size > best.size ? cur : best), pool[0]);
}

export function isDownloadReady(item: TorBoxDownloadItem): boolean {
  if (item.download_finished || item.cached) return true;
  if (typeof item.progress === 'number' && item.progress >= 1) return true;
  const state = (item.download_state || '').toLowerCase();
  return state === 'completed' || state === 'cached' || state === 'seeding' || state === 'uploading';
}

const FAILED_STATE_REGEX = /error|fail|dead|missing|unrepairable|par2_fail|corrupt|stalled|canceled|cancelled/i;

export function isDownloadFailed(item: TorBoxDownloadItem): boolean {
  if (isDownloadReady(item)) return false;
  const state = (item.download_state || '').toLowerCase();
  return FAILED_STATE_REGEX.test(state);
}

const PLAN_OR_QUOTA_REGEX = /PLAN_RESTRICTED|ACTIVE_LIMIT|RATE_LIMIT|UPGRADE|DOWNLOAD_LIMIT|COOLDOWN/i;

export class TorBoxUsenetError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isPlanOrQuotaError: boolean;

  constructor(message: string, status = 0, code = '') {
    super(message);
    this.name = 'TorBoxUsenetError';
    this.status = status;
    this.code = code;
    this.isPlanOrQuotaError =
      status === 403 ||
      status === 429 ||
      PLAN_OR_QUOTA_REGEX.test(code) ||
      PLAN_OR_QUOTA_REGEX.test(message);
  }
}

const TB_CLOUD_CACHE_PREFIX = 'https://cache.nuvio-adult.internal/v1-tb-cloud/';
const TB_CLOUD_CACHE_TTL_SECONDS = 30;
let tbCloudIsolateCache: { key: string; items: TorBoxCloudItem[]; expiresAt: number } | null = null;

export function resetTorboxCloudCacheForTest(): void {
  tbCloudIsolateCache = null;
}

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== 'undefined'
      ? ((caches as unknown as { default?: Cache }).default ?? null)
      : null;
  } catch {
    return null;
  }
}

export class TorBoxClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'User-Agent': 'NuvioAdultAddon/1.0',
    };
  }

  private async checkCached(
    endpoint: '/usenet/checkcached' | '/torrents/checkcached',
    hashes: string[]
  ): Promise<Set<string>> {
    const cached = new Set<string>();
    if (!this.isConfigured || hashes.length === 0) return cached;

    const unique = Array.from(new Set(hashes.map((h) => h.toLowerCase()).filter(Boolean)));
    const batchSize = 80;

    for (let i = 0; i < unique.length; i += batchSize) {
      const batch = unique.slice(i, i + batchSize);
      const url = new URL(`${this.baseUrl}${endpoint}`);
      url.searchParams.set('hash', batch.join(','));
      url.searchParams.set('format', 'object');

      try {
        const res = await fetch(url.toString(), { headers: this.authHeaders() });
        if (!res.ok) continue;
        const json = (await res.json()) as TorBoxEnvelope<Record<string, unknown> | null>;
        if (json.success && json.data && typeof json.data === 'object') {
          for (const [hash, val] of Object.entries(json.data)) {
            if (val) cached.add(hash.toLowerCase());
          }
        }
      } catch {
        // Non-fatal: treat as uncached
      }
    }

    return cached;
  }

  async checkUsenetCached(hashes: string[]): Promise<Set<string>> {
    return this.checkCached('/usenet/checkcached', hashes);
  }

  async checkTorrentCached(hashes: string[]): Promise<Set<string>> {
    return this.checkCached('/torrents/checkcached', hashes);
  }

  /**
   * Adds an NZB download to TorBox.
   * Downloads the NZB XML first so indexer redirects/auth never trip TorBox's no-redirect link rule,
   * falling back to passing the direct link if the fetch fails.
   */
  async createUsenetDownload(nzbUrl: string, name?: string): Promise<number> {
    const form = new FormData();
    let uploadedFile = false;

    try {
      const nzbRes = await fetch(nzbUrl, {
        headers: { 'User-Agent': 'NuvioAdultAddon/1.0' },
        redirect: 'follow',
      });
      if (nzbRes.ok) {
        const bytes = await nzbRes.arrayBuffer();
        if (bytes.byteLength > 0) {
          const filename = `${(name || 'release').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)}.nzb`;
          form.append('file', new Blob([bytes], { type: 'application/x-nzb' }), filename);
          uploadedFile = true;
        }
      }
    } catch {
      // Fall back to sending link directly
    }

    if (!uploadedFile) {
      form.append('link', nzbUrl);
    }
    if (name) {
      form.append('name', name.slice(0, 120));
    }
    // -1 = default post-processing (repair, extract, clean)
    form.append('post_processing', '-1');

    const res = await fetch(`${this.baseUrl}/usenet/createusenetdownload`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: form,
    });
    if (!res.ok) {
      let detail = '';
      let code = '';
      try {
        const errJson = (await res.json()) as { error?: string; detail?: string };
        code = errJson?.error || '';
        detail = errJson?.detail || '';
      } catch {
        // Non-JSON error body
      }
      throw new TorBoxUsenetError(
        `TorBox createusenetdownload failed (${res.status})${detail ? `: ${detail}` : ''}`,
        res.status,
        code
      );
    }
    const json = (await res.json()) as TorBoxEnvelope<{
      usenetdownload_id?: number;
      id?: number;
    }>;
    const id = json.data?.usenetdownload_id ?? json.data?.id;
    if (!json.success || !id) {
      const code = json.error || '';
      const detail = json.detail || code || 'unknown';
      throw new TorBoxUsenetError(`TorBox createusenetdownload error: ${detail}`, res.status, code);
    }
    return id;
  }

  /**
   * Lists completed Usenet & Torrent items from the user's personal TorBox cloud
   * (30s local PoP Edge Cache unless bypassCache=true).
   */
  async getMyCloudItems(opts: { bypassCache?: boolean } = {}): Promise<TorBoxCloudItem[]> {
    if (!this.isConfigured) return [];
    const hashKey = md5Hex(this.apiKey);
    const cacheKey = `${TB_CLOUD_CACHE_PREFIX}${hashKey}`;
    const now = Date.now();
    if (
      !opts.bypassCache &&
      tbCloudIsolateCache &&
      tbCloudIsolateCache.key === hashKey &&
      now < tbCloudIsolateCache.expiresAt
    ) {
      return tbCloudIsolateCache.items;
    }
    const cache = !opts.bypassCache ? getEdgeCache() : null;
    if (cache) {
      try {
        const hit = await cache.match(new Request(cacheKey));
        if (hit) {
          const parsed = (await hit.json()) as TorBoxCloudItem[];
          if (Array.isArray(parsed)) {
            tbCloudIsolateCache = {
              key: hashKey,
              items: parsed,
              expiresAt: now + TB_CLOUD_CACHE_TTL_SECONDS * 1000,
            };
            return parsed;
          }
        }
      } catch {
        // Non-fatal
      }
    }

    const [usenetList, torrentList] = await Promise.all([
      this.getUsenetList(Boolean(opts.bypassCache)).catch(() => []),
      this.getTorrentList(Boolean(opts.bypassCache)).catch(() => []),
    ]);

    const items: TorBoxCloudItem[] = [];
    const pushList = (list: TorBoxDownloadItem[], protocol: 'usenet' | 'torrent') => {
      for (const entry of list) {
        if (!entry || !isDownloadReady(entry)) continue;
        const files = Array.isArray(entry.files) ? entry.files : undefined;
        const hasVideo = !files || files.length === 0 || Boolean(pickMainVideoFile(files));
        if (!hasVideo) continue;
        const mainVideo = pickMainVideoFile(files);
        const totalFileSize = files ? files.reduce((sum, f) => sum + (f.size || 0), 0) : 0;
        items.push({
          id: entry.id,
          fileId: mainVideo?.id,
          protocol,
          name: entry.name || mainVideo?.short_name || mainVideo?.name || `TorBox ${protocol} #${entry.id}`,
          sizeBytes: mainVideo?.size || entry.size || totalFileSize || 0,
          hash: entry.hash,
          files,
          updatedAt: entry.updated_at || entry.created_at,
        });
      }
    };

    pushList(usenetList, 'usenet');
    pushList(torrentList, 'torrent');

    items.sort((a, b) => {
      const tA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const tB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      if (!Number.isNaN(tA) && !Number.isNaN(tB) && tA !== tB) return tB - tA;
      return b.id - a.id;
    });

    if (items.length > 0) {
      tbCloudIsolateCache = {
        key: hashKey,
        items,
        expiresAt: now + TB_CLOUD_CACHE_TTL_SECONDS * 1000,
      };
    }

    if (cache && items.length > 0) {
      try {
        await cache.put(
          new Request(cacheKey),
          new Response(JSON.stringify(items), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=${TB_CLOUD_CACHE_TTL_SECONDS}`,
            },
          })
        );
      } catch {
        // Non-fatal
      }
    }

    return items;
  }

  async getUsenetList(bypassCache = true): Promise<TorBoxDownloadItem[]> {
    const url = new URL(`${this.baseUrl}/usenet/mylist`);
    if (bypassCache) url.searchParams.set('bypass_cache', 'true');
    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) return [];
    const json = (await res.json()) as TorBoxEnvelope<TorBoxDownloadItem[]>;
    return Array.isArray(json.data) ? json.data : [];
  }

  async requestUsenetDownloadLink(
    usenetId: number,
    fileId: number,
    userIp?: string
  ): Promise<string> {
    const url = new URL(`${this.baseUrl}/usenet/requestdl`);
    url.searchParams.set('token', this.apiKey);
    url.searchParams.set('usenet_id', String(usenetId));
    url.searchParams.set('file_id', String(fileId));
    if (userIp) url.searchParams.set('user_ip', userIp);

    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) {
      throw new Error(`TorBox usenet requestdl failed (${res.status})`);
    }
    const json = (await res.json()) as TorBoxEnvelope<string>;
    if (!json.success || !json.data) {
      throw new Error(`TorBox usenet requestdl error: ${json.detail || json.error || 'unknown'}`);
    }
    return json.data;
  }

  async createTorrent(magnet: string): Promise<number> {
    const form = new FormData();
    form.append('magnet', magnet);

    const res = await fetch(`${this.baseUrl}/torrents/createtorrent`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: form,
    });
    if (!res.ok) {
      throw new Error(`TorBox createtorrent failed (${res.status})`);
    }
    const json = (await res.json()) as TorBoxEnvelope<{ torrent_id?: number; id?: number }>;
    const id = json.data?.torrent_id ?? json.data?.id;
    if (!json.success || !id) {
      throw new Error(`TorBox createtorrent error: ${json.detail || json.error || 'unknown'}`);
    }
    return id;
  }

  async getTorrentList(bypassCache = true): Promise<TorBoxDownloadItem[]> {
    const url = new URL(`${this.baseUrl}/torrents/mylist`);
    if (bypassCache) url.searchParams.set('bypass_cache', 'true');
    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) return [];
    const json = (await res.json()) as TorBoxEnvelope<TorBoxDownloadItem[]>;
    return Array.isArray(json.data) ? json.data : [];
  }

  async requestTorrentDownloadLink(
    torrentId: number,
    fileId: number,
    userIp?: string
  ): Promise<string> {
    const url = new URL(`${this.baseUrl}/torrents/requestdl`);
    url.searchParams.set('token', this.apiKey);
    url.searchParams.set('torrent_id', String(torrentId));
    url.searchParams.set('file_id', String(fileId));
    if (userIp) url.searchParams.set('user_ip', userIp);

    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) {
      throw new Error(`TorBox torrent requestdl failed (${res.status})`);
    }
    const json = (await res.json()) as TorBoxEnvelope<string>;
    if (!json.success || !json.data) {
      throw new Error(`TorBox torrent requestdl error: ${json.detail || json.error || 'unknown'}`);
    }
    return json.data;
  }

  async getUsenetById(usenetId: number, bypassCache = true): Promise<TorBoxDownloadItem | null> {
    const url = new URL(`${this.baseUrl}/usenet/mylist`);
    url.searchParams.set('id', String(usenetId));
    if (bypassCache) url.searchParams.set('bypass_cache', 'true');
    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) return null;
    const json = (await res.json()) as TorBoxEnvelope<TorBoxDownloadItem | TorBoxDownloadItem[] | null>;
    if (!json.data) return null;
    return Array.isArray(json.data) ? (json.data.find((d) => d.id === usenetId) ?? null) : json.data;
  }

  async getTorrentById(torrentId: number, bypassCache = true): Promise<TorBoxDownloadItem | null> {
    const url = new URL(`${this.baseUrl}/torrents/mylist`);
    url.searchParams.set('id', String(torrentId));
    if (bypassCache) url.searchParams.set('bypass_cache', 'true');
    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) return null;
    const json = (await res.json()) as TorBoxEnvelope<TorBoxDownloadItem | TorBoxDownloadItem[] | null>;
    if (!json.data) return null;
    return Array.isArray(json.data) ? (json.data.find((d) => d.id === torrentId) ?? null) : json.data;
  }

  /**
   * Direct single-round-trip CDN redirect using `redirect=true` (~290ms vs ~565ms JSON + mylist).
   * Falls back to JSON `requestdl` if the endpoint returns 200 JSON instead of a 30x redirect.
   */
  async requestDirectRedirectUrl(
    protocol: 'usenet' | 'torrent',
    downloadId: number,
    fileId: number,
    userIp?: string
  ): Promise<string> {
    const endpoint = protocol === 'usenet' ? '/usenet/requestdl' : '/torrents/requestdl';
    const idParam = protocol === 'usenet' ? 'usenet_id' : 'torrent_id';
    const url = new URL(`${this.baseUrl}${endpoint}`);
    url.searchParams.set('token', this.apiKey);
    url.searchParams.set(idParam, String(downloadId));
    url.searchParams.set('file_id', String(fileId));
    url.searchParams.set('redirect', 'true');
    if (userIp) url.searchParams.set('user_ip', userIp);

    const res = await fetch(url.toString(), {
      headers: this.authHeaders(),
      redirect: 'manual',
    });
    const loc = res.headers.get('location');
    if (loc && (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307)) {
      return loc;
    }
    if (res.ok) {
      const json = (await res.json()) as TorBoxEnvelope<string>;
      if (json.success && json.data) return json.data;
    }
    return protocol === 'usenet'
      ? this.requestUsenetDownloadLink(downloadId, fileId, userIp)
      : this.requestTorrentDownloadLink(downloadId, fileId, userIp);
  }

  async deleteUsenetDownload(usenetId: number): Promise<void> {
    if (!this.isConfigured) return;
    try {
      await fetch(`${this.baseUrl}/usenet/controlusenetdownload`, {
        method: 'POST',
        headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ usenet_id: usenetId, operation: 'delete' }),
      });
    } catch {
      // Non-fatal
    }
  }

  async deleteTorrent(torrentId: number): Promise<void> {
    if (!this.isConfigured) return;
    try {
      await fetch(`${this.baseUrl}/torrents/controltorrent`, {
        method: 'POST',
        headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ torrent_id: torrentId, operation: 'delete' }),
      });
    } catch {
      // Non-fatal
    }
  }
}

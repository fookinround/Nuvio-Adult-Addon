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
  files?: TorBoxFile[];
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
      throw new Error(`TorBox createusenetdownload failed (${res.status})`);
    }
    const json = (await res.json()) as TorBoxEnvelope<{
      usenetdownload_id?: number;
      id?: number;
    }>;
    const id = json.data?.usenetdownload_id ?? json.data?.id;
    if (!json.success || !id) {
      throw new Error(`TorBox createusenetdownload error: ${json.detail || json.error || 'unknown'}`);
    }
    return id;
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

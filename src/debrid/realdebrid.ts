export interface RdFile {
  id: number;
  path: string;
  bytes: number;
  selected: number;
}

export interface RdTorrentInfo {
  id: string;
  filename: string;
  status: string;
  progress: number;
  files?: RdFile[];
  links?: string[];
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

export function pickRdVideoFile(files?: RdFile[], matchHint?: string): RdFile | null {
  if (!files || files.length === 0) return null;
  const videoFiles = files.filter((f) => VIDEO_EXT_REGEX.test(f.path || ''));
  const candidates = videoFiles.length > 0 ? videoFiles : files;
  const nonSample = candidates.filter((f) => !SKIP_CLIP_REGEX.test(f.path || ''));
  const pool = nonSample.length > 0 ? nonSample : candidates;

  if (pool.length > 1 && matchHint) {
    const hintTokens = Array.from(new Set(tokenizeForHint(matchHint)));
    if (hintTokens.length > 0) {
      let bestFile: RdFile | null = null;
      let bestHits = 0;
      for (const f of pool) {
        const fileWordSet = new Set(tokenizeForHint(f.path || ''));
        const hits = hintTokens.filter((t) => fileWordSet.has(t)).length;
        if (
          hits > bestHits ||
          (hits === bestHits && bestFile && f.bytes > bestFile.bytes)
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

  return pool.reduce((best, cur) => (cur.bytes > best.bytes ? cur : best), pool[0]);
}

export function pickRdLink(info: RdTorrentInfo, matchHint?: string): string | null {
  const links = info.links || [];
  if (links.length === 0) return null;
  if (links.length === 1) return links[0];

  const selectedFiles = (info.files || []).filter((f) => f.selected === 1);
  if (selectedFiles.length === links.length) {
    const best = pickRdVideoFile(selectedFiles, matchHint);
    if (best) {
      const idx = selectedFiles.findIndex((f) => f.id === best.id);
      if (idx >= 0 && links[idx]) return links[idx];
    }
  }

  return links[0];
}

export class RealDebridClient {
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

  async addMagnet(magnet: string): Promise<string> {
    const body = new URLSearchParams({ magnet });
    const res = await fetch(`${this.baseUrl}/torrents/addMagnet`, {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new Error(`Real-Debrid addMagnet failed (${res.status})`);
    }
    const json = (await res.json()) as { id?: string };
    if (!json.id) {
      throw new Error('Real-Debrid addMagnet returned no torrent id');
    }
    return json.id;
  }

  async getTorrentInfo(id: string): Promise<RdTorrentInfo> {
    const res = await fetch(`${this.baseUrl}/torrents/info/${encodeURIComponent(id)}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Real-Debrid torrent info failed (${res.status})`);
    }
    return (await res.json()) as RdTorrentInfo;
  }

  async selectFiles(id: string, files: string): Promise<void> {
    const body = new URLSearchParams({ files });
    const res = await fetch(`${this.baseUrl}/torrents/selectFiles/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok && res.status !== 204) {
      throw new Error(`Real-Debrid selectFiles failed (${res.status})`);
    }
  }

  async unrestrictLink(link: string): Promise<string> {
    const body = new URLSearchParams({ link });
    const res = await fetch(`${this.baseUrl}/unrestrict/link`, {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new Error(`Real-Debrid unrestrict failed (${res.status})`);
    }
    const json = (await res.json()) as { download?: string };
    if (!json.download) {
      throw new Error('Real-Debrid unrestrict returned no download URL');
    }
    return json.download;
  }

  async getTorrents(): Promise<RdTorrentInfo[]> {
    if (!this.isConfigured) return [];
    try {
      const res = await fetch(`${this.baseUrl}/torrents?limit=50`, {
        headers: this.authHeaders(),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as RdTorrentInfo[];
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  async deleteTorrent(id: string): Promise<void> {
    if (!this.isConfigured) return;
    try {
      await fetch(`${this.baseUrl}/torrents/delete/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: this.authHeaders(),
      });
    } catch {
      // Non-fatal
    }
  }
}

import type { IndexerResult } from '../types/metadata';

const PLAYABLE_INDEX_KEY = 'playable_index_v2';
const MAX_PLAYABLE_ENTRIES = 1200;
const ISOLATE_TTL_MS = 45_000;
const ENTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface PlayableStreamEntry {
  protocol: 'usenet' | 'torrent' | 'easynews';
  indexer: string;
  title: string;
  resolution: IndexerResult['resolution'];
  codec?: string;
  container?: 'mp4' | 'mkv' | 'other';
  sizeBytes: number;
  matchScore: number;
  cached?: boolean;
  fromMyCloud?: boolean;
  torboxId?: number;
  fileId?: number;
  infoHash?: string;
  cacheHash?: string;
  downloadUrl?: string;
  magnetUrl?: string;
  moovFastStart?: boolean;
  verifiedAt: number;
}

interface PlayableIndexStore {
  entries: Record<string, PlayableStreamEntry[]>;
  updatedAt: number;
}

let isolateCache: { kv: KVNamespace; data: PlayableIndexStore; loadedAt: number } | null = null;

export function resetPlayableIndexCacheForTest(): void {
  isolateCache = null;
}

function emptyStore(): PlayableIndexStore {
  return { entries: {}, updatedAt: 0 };
}

/**
 * Checks whether an MP4 byte buffer (first 64 KB) places the `moov` atom before `mdat`
 * (true HTTP Fast-Start / instant-seek MP4).
 */
export function hasMoovBeforeMdat(bytes: Uint8Array): boolean | undefined {
  if (bytes.byteLength < 16) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let sawMoov = false;
  let sawMdat = false;

  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset, false);
    const type =
      String.fromCharCode(bytes[offset + 4]) +
      String.fromCharCode(bytes[offset + 5]) +
      String.fromCharCode(bytes[offset + 6]) +
      String.fromCharCode(bytes[offset + 7]);

    if (type === 'moov') {
      sawMoov = true;
      if (!sawMdat) return true;
      return false;
    }
    if (type === 'mdat') {
      sawMdat = true;
      return false;
    }
    if (size === 1 && offset + 16 <= bytes.byteLength) {
      // 64-bit extended box size
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      const extSize = hi * 2 ** 32 + lo;
      if (!extSize || extSize < 16) break;
      offset += extSize;
    } else if (size >= 8) {
      offset += size;
    } else {
      break;
    }
  }

  if (sawMoov && !sawMdat) return true;
  if (sawMdat && !sawMoov) return false;
  // Fallback raw scan for partial/truncated buffers
  const latin = new TextDecoder('latin1').decode(bytes);
  const moovIdx = latin.indexOf('moov');
  const mdatIdx = latin.indexOf('mdat');
  if (moovIdx !== -1 && (mdatIdx === -1 || moovIdx < mdatIdx)) return true;
  if (mdatIdx !== -1 && moovIdx === -1) return false;
  return undefined;
}

/**
 * Fetches the first 64 KB of a direct CDN MP4 URL (strictly in background cron/promotion)
 * to verify whether the `moov` atom is at the front for instant iPad playback & scrubbing.
 */
export async function probeMp4FastStart(
  cdnUrl: string,
  timeoutMs = 3500
): Promise<boolean | undefined> {
  if (!/^https?:\/\//i.test(cdnUrl)) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(cdnUrl, {
      headers: {
        Range: 'bytes=0-65535',
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      signal: controller.signal,
    });
    if (res.status !== 206 && res.status !== 200) return undefined;
    const buf = new Uint8Array(await res.arrayBuffer());
    return hasMoovBeforeMdat(buf);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadPlayableIndex(
  kv: KVNamespace | undefined,
  opts: { bypassCache?: boolean } = {}
): Promise<PlayableIndexStore> {
  if (!kv) return emptyStore();
  const now = Date.now();
  if (
    !opts.bypassCache &&
    isolateCache &&
    isolateCache.kv === kv &&
    now - isolateCache.loadedAt < ISOLATE_TTL_MS
  ) {
    return isolateCache.data;
  }
  try {
    const raw = (await kv.get(PLAYABLE_INDEX_KEY, 'json')) as Partial<PlayableIndexStore> | null;
    const store: PlayableIndexStore = {
      entries: raw?.entries && typeof raw.entries === 'object' ? raw.entries : {},
      updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : 0,
    };
    isolateCache = { kv, data: store, loadedAt: now };
    return store;
  } catch {
    return emptyStore();
  }
}

export async function savePlayableIndex(
  kv: KVNamespace | undefined,
  store: PlayableIndexStore
): Promise<void> {
  if (!kv) return;
  try {
    const now = Date.now();
    const pairs = Object.entries(store.entries)
      .filter(([, list]) => Array.isArray(list) && list.length > 0)
      .map(([id, list]) => {
        const fresh = list.filter((e) => now - e.verifiedAt <= ENTRY_TTL_MS).slice(0, 3);
        const latest = fresh.reduce((m, e) => Math.max(m, e.verifiedAt), 0);
        return { id, fresh, latest };
      })
      .filter((p) => p.fresh.length > 0)
      .sort((a, b) => b.latest - a.latest)
      .slice(0, MAX_PLAYABLE_ENTRIES);

    const trimmed: PlayableIndexStore = {
      entries: Object.fromEntries(pairs.map((p) => [p.id, p.fresh])),
      updatedAt: now,
    };
    await kv.put(PLAYABLE_INDEX_KEY, JSON.stringify(trimmed));
    isolateCache = { kv, data: trimmed, loadedAt: now };
  } catch {
    // Non-fatal
  }
}

export async function getIndexedStreams(
  kv: KVNamespace | undefined,
  mediaId: string
): Promise<IndexerResult[]> {
  if (!kv || !mediaId) return [];
  const store = await loadPlayableIndex(kv);
  const list = store.entries[mediaId];
  if (!Array.isArray(list) || list.length === 0) return [];
  const now = Date.now();
  return list
    .filter((e) => now - e.verifiedAt <= ENTRY_TTL_MS)
    .map((e) => ({
      title: e.title,
      protocol: e.protocol,
      indexer: e.indexer,
      downloadUrl: e.downloadUrl,
      magnetUrl: e.magnetUrl,
      infoHash: e.infoHash,
      cacheHash: e.cacheHash,
      sizeBytes: e.sizeBytes,
      resolution: e.resolution,
      codec: e.codec,
      container: e.container,
      matchScore: e.matchScore,
      cached: e.cached,
      fromMyCloud: e.fromMyCloud,
      torboxId: e.torboxId,
      fileId: e.fileId,
      moovFastStart: e.moovFastStart,
    }));
}

export async function upsertIndexedStreams(
  kv: KVNamespace | undefined,
  updates: Array<{ mediaId: string; streams: PlayableStreamEntry[] }>
): Promise<void> {
  if (!kv || updates.length === 0) return;
  const store = await loadPlayableIndex(kv, { bypassCache: true });
  const nextEntries: Record<string, PlayableStreamEntry[]> = { ...store.entries };
  let changed = false;
  for (const u of updates) {
    if (!u.mediaId || u.streams.length === 0) continue;
    nextEntries[u.mediaId] = u.streams.slice(0, 3);
    changed = true;
  }
  if (changed) {
    await savePlayableIndex(kv, { entries: nextEntries, updatedAt: Date.now() });
  }
}

export async function evictIndexedStreams(
  kv: KVNamespace | undefined,
  mediaId: string
): Promise<void> {
  if (!kv || !mediaId) return;
  const store = await loadPlayableIndex(kv, { bypassCache: true });
  if (!(mediaId in store.entries)) return;
  const nextEntries = { ...store.entries };
  delete nextEntries[mediaId];
  await savePlayableIndex(kv, { entries: nextEntries, updatedAt: Date.now() });
}

export function indexerResultToPlayableEntry(
  r: IndexerResult,
  opts: { moovFastStart?: boolean } = {}
): PlayableStreamEntry {
  return {
    protocol: r.protocol,
    indexer: r.indexer,
    title: r.title,
    resolution: r.resolution,
    codec: r.codec,
    container: r.container,
    sizeBytes: r.sizeBytes,
    matchScore: r.matchScore,
    cached: r.cached,
    fromMyCloud: r.fromMyCloud,
    torboxId: r.torboxId,
    fileId: r.fileId,
    infoHash: r.infoHash,
    cacheHash: r.cacheHash,
    downloadUrl: r.downloadUrl,
    magnetUrl: r.magnetUrl,
    moovFastStart: opts.moovFastStart ?? r.moovFastStart,
    verifiedAt: Date.now(),
  };
}

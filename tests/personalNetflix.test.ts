import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/config/env';
import { resetTorboxCloudCacheForTest } from '../src/debrid/torbox';
import { handleMeta } from '../src/handlers/meta';
import { handleResolve, resetResolvedUrlCacheForTest } from '../src/handlers/resolve';
import { handleStream } from '../src/handlers/stream';
import app from '../src/index';
import type { Env } from '../src/types/config';
import { signPayload } from '../src/utils/crypto';
import { resetLibraryCacheForTest, saveVerifiedLibrary, emptyVerifiedLibrary } from '../src/utils/library';
import {
  evictIndexedStreams,
  getIndexedStreams,
  hasMoovBeforeMdat,
  resetPlayableIndexCacheForTest,
  upsertIndexedStreams,
} from '../src/utils/playableIndex';
import {
  addToMyList,
  addToWantlist,
  hideMediaId,
  loadTasteProfile,
  removeFromMyList,
  removeFromWantlist,
  resetProfileCacheForTest,
} from '../src/utils/profile';

function createMockKv() {
  const store = new Map<string, string>();
  const get = vi.fn(async (key: string, type?: string) => {
    const val = store.get(key);
    if (val === undefined) return null;
    return type === 'json' ? JSON.parse(val) : val;
  });
  const put = vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  });
  return {
    kv: { get, put, delete: vi.fn(async (k: string) => { store.delete(k); }) } as unknown as KVNamespace,
    get,
    put,
    store,
  };
}

function makeBox(type: string, payloadSize = 8): Uint8Array {
  const total = 8 + payloadSize;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint32(0, total, false);
  for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
  return buf;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe('Personal Netflix v3.0', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetPlayableIndexCacheForTest();
    resetResolvedUrlCacheForTest();
    resetTorboxCloudCacheForTest();
    resetProfileCacheForTest();
    resetLibraryCacheForTest();
  });

  it('detects MP4 Fast-Start (moov before mdat vs mdat before moov)', () => {
    const fastStart = concatBytes(makeBox('ftyp', 12), makeBox('moov', 16), makeBox('mdat', 32));
    const slowStart = concatBytes(makeBox('ftyp', 12), makeBox('mdat', 32), makeBox('moov', 16));
    expect(hasMoovBeforeMdat(fastStart)).toBe(true);
    expect(hasMoovBeforeMdat(slowStart)).toBe(false);
  });

  it('caches playable_index_v2 in isolate memory and supports upsert/evict', async () => {
    const { kv, get } = createMockKv();
    await upsertIndexedStreams(kv, [
      {
        mediaId: 'stash:scene:s1',
        streams: [
          {
            protocol: 'usenet',
            indexer: 'NinjaCentral',
            title: 'MatureNL.25.01.01.Scene.1080p.MP4',
            resolution: '1080p',
            container: 'mp4',
            sizeBytes: 2e9,
            matchScore: 95,
            cached: true,
            torboxId: 101,
            fileId: 7,
            moovFastStart: true,
            verifiedAt: Date.now(),
          },
        ],
      },
    ]);
    get.mockClear();
    const first = await getIndexedStreams(kv, 'stash:scene:s1');
    const second = await getIndexedStreams(kv, 'stash:scene:s1');
    expect(first).toHaveLength(1);
    expect(first[0].fileId).toBe(7);
    expect(second[0].moovFastStart).toBe(true);
    expect(get).toHaveBeenCalledTimes(0); // served from isolate memory cache

    await evictIndexedStreams(kv, 'stash:scene:s1');
    expect(await getIndexedStreams(kv, 'stash:scene:s1')).toEqual([]);
  });

  it('resolves TorBox streams via zero-mylist direct redirect=true and hits L1 cache on second call', async () => {
    const cfg = resolveConfig(
      { TORBOX_API_KEY: 'tb-key', SIGNING_SECRET: 'sec-1' },
      {}
    );
    const token = await signPayload(
      {
        protocol: 'usenet',
        torboxId: 555,
        fileId: 9,
        title: 'Test.Release.1080p.MP4',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 307,
        headers: { Location: 'https://store-091.wnam.tb-cdn.io/stream/fast.mp4' },
      })
    );

    const r1 = await handleResolve({
      config: cfg,
      protocol: 'usenet',
      token,
      requestUrl: `https://example.com/resolve/usenet/${token}`,
      userIp: '1.1.1.1',
    });
    expect(r1.status).toBe(302);
    expect(r1.redirectUrl).toBe('https://store-091.wnam.tb-cdn.io/stream/fast.mp4');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0].toString()).toContain('redirect=true');
    expect(fetchSpy.mock.calls[0][0].toString()).not.toContain('mylist');

    // Second call hits L1 isolate memory cache with 0 network calls
    const r2 = await handleResolve({
      config: cfg,
      protocol: 'usenet',
      token,
      requestUrl: `https://example.com/resolve/usenet/${token}`,
    });
    expect(r2.status).toBe(302);
    expect(r2.redirectUrl).toBe('https://store-091.wnam.tb-cdn.io/stream/fast.mp4');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('fast-returns from playable_index_v2 with 0 indexer calls and applies Netflix Clean Mode', async () => {
    const { kv } = createMockKv();
    const cfg = resolveConfig(
      { TORBOX_API_KEY: 'tb-key', SIGNING_SECRET: 'sec-2', NZBFINDER_API_KEY: 'nf-key' },
      { netflixCleanMode: true }
    );
    await upsertIndexedStreams(kv, [
      {
        mediaId: 'stash:scene:fast-1',
        streams: [
          {
            protocol: 'usenet',
            indexer: 'My Cloud (Usenet)',
            title: 'MatureNL.25.05.01.Fast.1080p.MP4',
            resolution: '1080p',
            container: 'mp4',
            sizeBytes: 2.1e9,
            matchScore: 95,
            cached: true,
            fromMyCloud: true,
            torboxId: 777,
            fileId: 12,
            moovFastStart: true,
            verifiedAt: Date.now(),
          },
        ],
      },
    ]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await handleStream(cfg, 'stash:scene:fast-1', 'https://example.com', 'tok', { kv });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.streams).toHaveLength(1);
    expect(res.streams[0].name).toContain('▶️ Instant Play');
    expect(res.streams[0].description).toContain('⚡ Fast-Start');
    expect(res.streams[0].behaviorHints?.bingeGroup).toBe('personal-netflix-primary');
  });

  it('serves KV-first /meta without calling StashDB or TPDB', async () => {
    const { kv } = createMockKv();
    const lib = emptyVerifiedLibrary();
    lib.scenes.push({
      id: 'stash:scene:kv-1',
      rawId: 'kv-1',
      preview: { id: 'stash:scene:kv-1', type: 'series', name: 'KV Fast Scene', posterShape: 'landscape' },
      performerIds: ['p1'],
      performerNames: ['Jane Doe'],
      tags: ['MILF'],
      studioName: 'MatureNL',
      date: '2025-05-10',
      popularityScore: 90,
      streamSource: 'torbox',
      verifiedAt: Date.now(),
    });
    await saveVerifiedLibrary(kv, lib);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const cfg = resolveConfig({ STASHDB_API_KEY: 'stash-key' }, {});
    const res = await handleMeta(cfg, 'stash:scene:kv-1', kv);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.meta?.name).toBe('KV Fast Scene');
    expect(res.meta?.videos?.[0]?.id).toBe('stash:scene:kv-1');
  });

  it('persists My List, Hide, and Wantlist CRUD operations cleanly', async () => {
    const { kv } = createMockKv();
    await addToMyList(kv, { id: 'stash:scene:1', type: 'series', name: 'Liked Scene' });
    await addToWantlist(kv, { id: 'tpdb:movie:9', kind: 'movie', title: 'Rare DVD 9' });
    let prof = await loadTasteProfile(kv);
    expect(prof.myList).toHaveLength(1);
    expect(prof.wantlist).toHaveLength(1);

    await hideMediaId(kv, 'stash:scene:1');
    prof = await loadTasteProfile(kv);
    expect(prof.hiddenIds).toContain('stash:scene:1');
    expect(prof.myList).toHaveLength(0);

    await removeFromMyList(kv, 'stash:scene:1');
    await removeFromWantlist(kv, 'tpdb:movie:9');
    prof = await loadTasteProfile(kv);
    expect(prof.wantlist).toHaveLength(0);
  });

  it('protects /dashboard and /api/* with ACCESS_TOKEN', async () => {
    const { kv } = createMockKv();
    const env: Env = { ACCESS_TOKEN: 'secret-999', ADDON_PREFS: kv };
    const unauth = await app.request('http://localhost/wrong/dashboard', {}, env);
    expect(unauth.status).toBe(401);

    const auth = await app.request('http://localhost/secret-999/dashboard', {}, env);
    expect(auth.status).toBe(200);
    expect(await auth.text()).toContain('Control Center');

    const dataRes = await app.request('http://localhost/secret-999/api/dashboard-data', {}, env);
    expect(dataRes.status).toBe(200);
    const json = (await dataRes.json()) as { ok: boolean; version: string };
    expect(json.ok).toBe(true);
    expect(json.version).toBe('3.0.0');
  });

  it('uses forgiving raw Newznab search in dashboard (keeps all volumes, date-stamped scenes, acronyms, and marks inCloud)', async () => {
    const { expandDashboardSearchQueries, searchNewznabForDashboard } = await import(
      '../src/handlers/dashboard'
    );
    expect(expandDashboardSearchQueries('MatureNL Nina')).toEqual(['MatureNL Nina', 'Mature NL Nina']);
    expect(expandDashboardSearchQueries('M.I.L.F. Jugs 8')).toEqual(['MILF Jugs 8', 'MILF Jugs 08']);

    const cfg = resolveConfig(
      {
        NZBFINDER_URL: 'https://nzbfinder.test/api',
        NZBFINDER_API_KEY: 'nf-key',
        TORBOX_API_KEY: 'tb-key',
      },
      {}
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/usenet/mylist')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 1,
                name: 'MILF.Jugs.08.2024.XXX.1080p.MP4',
                download_finished: true,
                files: [{ id: 10, name: 'main.mp4', size: 2_000_000_000 }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/torrents/mylist')) {
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }
      return new Response(
        `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
          <item><title>MILF.Jugs.02.2020.XXX.1080p.MP4</title><link>https://nf/2.nzb</link><newznab:attr name="size" value="2147483648"/></item>
          <item><title>MILF.Jugs.08.2024.XXX.1080p.MP4</title><link>https://nf/8.nzb</link><newznab:attr name="size" value="2247483648"/></item>
          <item><title>MILF.Jugs.14.2025.XXX.2160p.MP4</title><link>https://nf/14.nzb</link><newznab:attr name="size" value="4147483648"/></item>
          <item><title>MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4</title><link>https://nf/mnl.nzb</link><newznab:attr name="size" value="1800000000"/></item>
          <item><title>MILF.Jugs.VR.180.Oculus.2024</title><link>https://nf/vr.nzb</link><newznab:attr name="size" value="5000000000"/></item>
        </channel></rss>`,
        { status: 200 }
      );
    });

    const vols = await searchNewznabForDashboard(cfg, 'MILF Jugs');
    expect(vols.map((r) => r.title)).toContain('MILF.Jugs.02.2020.XXX.1080p.MP4');
    expect(vols.map((r) => r.title)).toContain('MILF.Jugs.08.2024.XXX.1080p.MP4');
    expect(vols.map((r) => r.title)).toContain('MILF.Jugs.14.2025.XXX.2160p.MP4');
    expect(vols.some((r) => r.title.includes('VR.180'))).toBe(false);
    expect(vols.find((r) => r.title.includes('08'))?.inCloud).toBe(true);

    const scenes = await searchNewznabForDashboard(cfg, 'MatureNL Nina');
    expect(scenes.map((r) => r.title)).toContain('MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4');
    expect(scenes[0].isScene).toBe(true);
  });
});

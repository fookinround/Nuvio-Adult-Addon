import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/config/env';
import type { TorBoxCloudItem } from '../src/debrid/torbox';
import {
  cleanCloudDisplayTitle,
  decodeCloudName,
  loadCloudMetaCache,
  matchCloudItemLocally,
  parseCloudRelease,
  resetCloudMetaCacheForTest,
  resolveCloudItemRemote,
  saveCloudMetaCache,
} from '../src/utils/cloudMeta';
import { emptyVerifiedLibrary } from '../src/utils/library';
import { emptyVerifiedMoviesLibrary } from '../src/utils/moviesLibrary';

function createMockKv() {
  const store = new Map<string, string>();
  return {
    kv: {
      get: vi.fn(async (key: string, type?: string) => {
        const val = store.get(key);
        if (val === undefined) return null;
        return type === 'json' ? JSON.parse(val) : val;
      }),
      put: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      delete: vi.fn(async (key: string) => {
        store.delete(key);
      }),
    } as unknown as KVNamespace,
    store,
  };
}

describe('cloudMeta metadata enrichment', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetCloudMetaCacheForTest();
  });

  it('decodes URL-encoded filenames cleanly without throwing on stray percent signs', () => {
    expect(
      decodeCloudName('MatureNL%2026%2012%2006%20Lacey%20Starr%20British%20GILF.mp4')
    ).toBe('MatureNL 26 12 06 Lacey Starr British GILF.mp4');
    expect(cleanCloudDisplayTitle('MyFriendsHotMom.26.04.12.Charlee.Chase.REMASTERED.XXX.1080p.MP4')).toBe(
      'MyFriendsHotMom 26 04 12 Charlee Chase'
    );
    expect(decodeCloudName('100% Real MILF')).toBe('100% Real MILF');
  });

  it('parses Studio + YY MM DD + Performer and Studio - Performer - Title release formats', () => {
    const p1 = parseCloudRelease('MatureNL%2026%2012%2006%20Lacey%20Starr%20British%20GILF%20Takes%20BBC');
    expect(p1.studio).toBe('MatureNL');
    expect(p1.date).toBe('2026-12-06');
    expect(p1.likelyMovie).toBe(false);
    expect(p1.cleanQuery).toContain('Lacey Starr');

    const p2 = parseCloudRelease('50PlusMilfs - Susanna Glam - Wife and mom Susanna Glam, 56, does her first DP');
    expect(p2.studio).toBe('50PlusMilfs');
    expect(p2.likelyMovie).toBe(true);
  });

  it('matches cloud items locally via playable_index_v2 torboxId and Studio+Date+Performer', () => {
    const sceneLib = emptyVerifiedLibrary();
    sceneLib.scenes.push({
      id: 'stash:scene:s-krystal',
      rawId: 's-krystal',
      preview: {
        id: 'stash:scene:s-krystal',
        type: 'series',
        name: 'Hot Pool Afternoon',
        poster: 'https://cdn.test/krystal.jpg',
        posterShape: 'landscape',
      },
      studioId: 'st-1',
      studioName: 'MyFriendsHotMom',
      performerIds: ['p-ks'],
      performerNames: ['Krystal Sparks'],
      tags: ['MILF'],
      date: '2025-01-10',
      popularityScore: 80,
      streamSource: 'torbox',
      verifiedAt: Date.now(),
    });
    const moviesLib = emptyVerifiedMoviesLibrary();
    moviesLib.movies.push({
      id: 'tpdb:movie:m-1',
      preview: {
        id: 'tpdb:movie:m-1',
        type: 'movie',
        name: 'MILF Jugs 8',
        poster: 'https://cdn.test/mj8.jpg',
        posterShape: 'poster',
      },
      studioName: 'Score',
      streamSource: 'torbox',
      verifiedAt: Date.now(),
    });

    // 1. Exact torboxId match via playable_index_v2
    const idxMap = new Map<number, string>([[9001, 'tpdb:movie:m-1']]);
    const m1: TorBoxCloudItem = {
      id: 9001,
      protocol: 'usenet',
      name: 'Random.Obfuscated.Release.Name.1080p.MP4',
      sizeBytes: 2e9,
    };
    const hit1 = matchCloudItemLocally(m1, sceneLib, moviesLib, undefined, idxMap);
    expect(hit1?.type).toBe('movie');
    expect(hit1?.preview.poster).toBe('https://cdn.test/mj8.jpg');

    // 2. Date + Studio + Performer match even when title differs completely
    const m2: TorBoxCloudItem = {
      id: 186524123,
      protocol: 'torrent',
      name: 'MyFriendsHotMom 25 01 10 Krystal Sparks',
      sizeBytes: 1.9e9,
    };
    const hit2 = matchCloudItemLocally(m2, sceneLib, moviesLib);
    expect(hit2?.type).toBe('scene');
    expect(hit2?.preview.id).toBe('stash:scene:s-krystal');
    expect(hit2?.preview.poster).toBe('https://cdn.test/krystal.jpg');
  });

  it('resolves unmatched cloud releases via StashDB and persists results to KV cache', async () => {
    const { kv } = createMockKv();
    const cfg = resolveConfig({ STASHDB_API_KEY: 'stash-key' }, {});

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            queryScenes: {
              scenes: [
                {
                  id: 'sc-lacey-1',
                  title: 'British GILF Takes BBC',
                  date: '2026-12-06',
                  images: [{ url: 'https://cdn.stash.test/lacey.jpg', width: 1280, height: 720 }],
                  studio: { id: 'st-mnl', name: 'MatureNL' },
                  performers: [{ performer: { id: 'p-ls', name: 'Lacey Starr', gender: 'FEMALE' } }],
                  tags: [{ name: 'MILF' }],
                },
              ],
            },
          },
        }),
        { status: 200 }
      )
    );

    const item: TorBoxCloudItem = {
      id: 186635028,
      protocol: 'torrent',
      name: 'MatureNL%2026%2012%2006%20Lacey%20Starr%20British%20GILF%20Takes%20BBC',
      sizeBytes: 2.2e9,
    };

    const resolved = await resolveCloudItemRemote(cfg, item);
    expect(resolved.resolvedFrom).toBe('stash');
    expect(resolved.preview?.poster).toBe('https://cdn.stash.test/lacey.jpg');
    expect(resolved.preview?.name).toBe('British GILF Takes BBC');

    await saveCloudMetaCache(kv, { 'tb:torrent:186635028': resolved });
    resetCloudMetaCacheForTest();
    const reloaded = await loadCloudMetaCache(kv);
    expect(reloaded.entries['tb:torrent:186635028']?.preview?.poster).toBe(
      'https://cdn.stash.test/lacey.jpg'
    );
  });
});

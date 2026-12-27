import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/config/env';
import { isDownloadFailed, TorBoxUsenetError } from '../src/debrid/torbox';
import { handleCatalog } from '../src/handlers/catalog';
import { handleMeta } from '../src/handlers/meta';
import { handleResolve } from '../src/handlers/resolve';
import { handleStream } from '../src/handlers/stream';
import {
  fetchLatestNewznabFeed,
  getConfiguredNewznabIndexers,
  resetNewznabCooldownsForTest,
  searchNewznab,
} from '../src/indexers/newznab';
import {
  buildSearchQueryWaves,
  rankAndFilterResults,
  scoreCandidate,
} from '../src/indexers/queryBuilder';
import * as torrents from '../src/indexers/torrents';
import type { IndexerResult, NormalizedMediaItem } from '../src/types/metadata';
import { signPayload } from '../src/utils/crypto';
import {
  parseUsenetReleaseForLookup,
  runUsenetDiscoveryRadar,
} from '../src/utils/usenetRadar';

function makeConfig(overrides: Parameters<typeof resolveConfig>[0] = {}) {
  return resolveConfig(
    {
      SIGNING_SECRET: 'test-secret',
      TORBOX_BASE_URL: 'https://api.torbox.app/v1/api',
      TORBOX_API_KEY: 'tb-key',
      TPDB_BASE_URL: 'https://api.theporndb.net',
      TPDB_API_KEY: 'tpdb-key',
      STASHDB_URL: 'https://stashdb.org/graphql',
      STASHDB_API_KEY: 'stash-key',
      NZBFINDER_URL: 'https://nzbfinder.ws/api',
      NZBFINDER_API_KEY: 'nf-key',
      NINJACENTRAL_URL: 'https://ninjacentral.co.za/api',
      NINJACENTRAL_API_KEY: 'nc-key',
      TREASUREMAPS_URL: 'https://treasure-maps.com/api',
      TREASUREMAPS_API_KEY: 'tm-key',
      ...overrides,
    },
    {}
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  resetNewznabCooldownsForTest();
});

describe('Multi-Newznab configuration, ordering & cooldown', () => {
  it('orders NZBFinder -> NinjaCentral -> EXTRA_NEWZNAB_INDEXERS -> Treasure Maps', () => {
    const cfg = makeConfig({
      EXTRA_NEWZNAB_INDEXERS: JSON.stringify([
        { name: 'DrunkenSlug', url: 'https://api.drunkenslug.com/api', apiKey: 'ds-key', categories: '6000,6040' },
        { name: 'InvalidNoKey', url: 'https://bad.example/api', apiKey: '' },
      ]),
    });
    const list = getConfiguredNewznabIndexers(cfg);
    expect(list.map((i) => i.name)).toEqual([
      'NZBFinder',
      'NinjaCentral',
      'DrunkenSlug',
      'Treasure Maps',
    ]);
    expect(list[2].categories).toBe('6000,6040');
  });

  it('cools down indexers returning Newznab error code 100 and skips subsequent calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<error code="100" description="Incorrect user credentials"/>', {
        status: 200,
        headers: { 'Content-Type': 'application/xml' },
      })
    );
    const idx = { name: 'Treasure Maps', baseUrl: 'https://treasure-maps.com/api', apiKey: 'bad' };
    const media: NormalizedMediaItem = {
      id: 'm1',
      source: 'tpdb',
      kind: 'movie',
      title: 'MILF Jugs 9',
      performers: [],
      tags: ['MILF'],
    };

    const first = await searchNewznab(idx, 'MILF Jugs 9', media);
    const second = await searchNewznab(idx, 'MILF Jugs 9', media);
    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('parses latest raw Newznab feed while skipping passworded items', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        `<?xml version="1.0"?>
         <rss><channel>
           <item>
             <title>MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4-P2P</title>
             <enclosure url="https://ninjacentral.co.za/getnzb/abc.nzb&amp;i=1&amp;r=k" length="1700000000" />
             <newznab:attr name="size" value="1700000000" />
           </item>
           <item>
             <title>Secret.Passworded.Release.XXX.1080p</title>
             <enclosure url="https://ninjacentral.co.za/getnzb/bad.nzb" length="1700000000" />
             <newznab:attr name="password" value="1" />
           </item>
         </channel></rss>`,
        { status: 200 }
      )
    );
    const items = await fetchLatestNewznabFeed(
      { name: 'NinjaCentral', baseUrl: 'https://ninjacentral.co.za/api', apiKey: 'k' },
      { query: 'Mature' }
    );
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('Nina.Hartley');
    expect(items[0].sizeBytes).toBe(1700000000);
  });
});

describe('TorBox Pro error classification & direct torboxId fast-path', () => {
  it('detects failed Usenet download states and classifies quota vs single-NZB errors', () => {
    expect(isDownloadFailed({ id: 1, name: 'x', download_state: 'failed_par2' })).toBe(true);
    expect(isDownloadFailed({ id: 2, name: 'x', download_state: 'missing articles' })).toBe(true);
    expect(isDownloadFailed({ id: 3, name: 'x', download_state: 'downloading' })).toBe(false);
    expect(isDownloadFailed({ id: 4, name: 'x', download_state: 'completed', download_finished: true })).toBe(false);

    expect(new TorBoxUsenetError('Rate limited', 429, 'RATE_LIMIT_EXCEEDED').isPlanOrQuotaError).toBe(true);
    expect(new TorBoxUsenetError('Plan restricted', 403, 'PLAN_RESTRICTED').isPlanOrQuotaError).toBe(true);
    expect(new TorBoxUsenetError('Bad NZB', 400, 'BOZO_NZB').isPlanOrQuotaError).toBe(false);
  });

  it('bypasses createUsenetDownload completely when payload.torboxId is provided', async () => {
    const cfg = makeConfig();
    const token = await signPayload(
      {
        protocol: 'usenet',
        torboxId: 777,
        sceneId: 'tb:usenet:777',
        title: 'MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4-P2P',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret
    );

    const fetchedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes('/usenet/mylist')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 777,
                name: 'MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4-P2P',
                download_finished: true,
                progress: 1,
                files: [{ id: 10, name: 'nina.mp4', size: 1_700_000_000 }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/usenet/requestdl')) {
        return new Response(
          JSON.stringify({ success: true, data: 'https://cdn.torbox.app/stream/777.mp4' }),
          { status: 200 }
        );
      }
      return new Response('unexpected', { status: 500 });
    });

    const res = await handleResolve({
      config: cfg,
      protocol: 'usenet',
      token,
      requestUrl: `https://example.com/resolve/usenet/${token}`,
      maxPolls: 2,
      pollDelayMs: 0,
    });
    expect(res.status).toBe(302);
    expect(res.redirectUrl).toBe('https://cdn.torbox.app/stream/777.mp4');
    expect(fetchedUrls.some((u) => u.includes('createusenetdownload'))).toBe(false);
  });

  it('exits immediately with 502 on failed TorBox download state', async () => {
    const cfg = makeConfig();
    const token = await signPayload(
      {
        protocol: 'usenet',
        torboxId: 888,
        title: 'Broken.NZB',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: [{ id: 888, name: 'Broken.NZB', download_state: 'unrepairable error', progress: 0.2 }],
        }),
        { status: 200 }
      )
    );
    const res = await handleResolve({
      config: cfg,
      protocol: 'usenet',
      token,
      requestUrl: `https://example.com/resolve/usenet/${token}`,
      maxPolls: 3,
      pollDelayMs: 0,
    });
    expect(res.status).toBe(502);
  });
});

describe('Niche query normalization & ranking tiers', () => {
  it('handles trailing ", The", dotted acronyms (M.I.L.F.), and Roman numeral volumes (Vol III <-> 3)', () => {
    const movie: NormalizedMediaItem = {
      id: 'm1',
      source: 'tpdb',
      kind: 'movie',
      title: 'Housewife, The Vol III',
      performers: [],
      tags: ['MILF'],
    };
    const { wave1, wave2 } = buildSearchQueryWaves(movie);
    expect(wave1[0]).toBe('The Housewife Vol III');
    expect(wave1).toContain('The Housewife 3');
    expect(wave1).toContain('The Housewife 03');
    expect(wave2).toContain('The Housewife Vol 3');
    expect(wave2).toContain('The Housewife #3');

    const milfMovie: NormalizedMediaItem = {
      id: 'm2',
      source: 'tpdb',
      kind: 'movie',
      title: 'M.I.L.F. Jugs 9',
      date: '2024-01-01',
      performers: [],
      tags: ['MILF'],
    };
    const milfWaves = buildSearchQueryWaves(milfMovie);
    expect(milfWaves.wave1).toContain('MILF Jugs 9');
    expect(scoreCandidate('MILF.Jugs.9.2024.XXX.1080p.MP4', milfMovie)).toBeGreaterThanOrEqual(75);
    expect(scoreCandidate('The.Housewife.3.2024.XXX.1080p.MP4', movie)).toBeGreaterThanOrEqual(75);
  });

  it('adds spaced studio, abbreviation+date, and DD.MM.YYYY variants for scenes', () => {
    const scene: NormalizedMediaItem = {
      id: 's1',
      source: 'stash',
      kind: 'scene',
      title: 'Nina Loves Older Fun',
      date: '2025-03-17',
      site: { id: 'site1', source: 'stash', name: 'MatureNL' },
      performers: [{ id: 'p1', source: 'stash', name: 'Nina Hartley', gender: 'FEMALE' }],
      tags: ['Mature'],
    };
    const { wave2 } = buildSearchQueryWaves(scene);
    expect(wave2).toContain('Mature NL Nina Hartley');
    expect(wave2).toContain('mnl 25.03.17');
    expect(wave2).toContain('Nina Hartley 17.03.2025');
  });

  it('ranks My Cloud #0 -> TorBox Usenet #1 -> TorBox Torrent #2 -> Easynews #3 -> RD #4, and uncached NZB ahead of torrent in fallback mode', () => {
    const cfg = makeConfig();
    const items: IndexerResult[] = [
      { title: 'RD Torrent', protocol: 'torrent', indexer: 'Knaben', magnetUrl: 'magnet:?xt=urn:btih:1111', sizeBytes: 2e9, resolution: '1080p', matchScore: 90, seeders: 5 },
      { title: 'Easynews Hit', protocol: 'easynews', indexer: 'Easynews', downloadUrl: 'https://en/1', sizeBytes: 2e9, resolution: '1080p', matchScore: 90 },
      { title: 'TB Cached Torrent', protocol: 'torrent', indexer: 'Knaben', infoHash: '2222', sizeBytes: 2e9, resolution: '1080p', matchScore: 90, cached: true },
      { title: 'TB Cached Usenet', protocol: 'usenet', indexer: 'NinjaCentral', downloadUrl: 'https://nc/1', cacheHash: 'u1', sizeBytes: 2e9, resolution: '1080p', matchScore: 90, cached: true },
      { title: 'My Cloud Item', protocol: 'usenet', indexer: 'My Cloud (Usenet)', torboxId: 12, cacheHash: 'tbid:usenet:12', sizeBytes: 2e9, resolution: '1080p', matchScore: 90, cached: true, fromMyCloud: true },
    ];
    const ranked = rankAndFilterResults(items, cfg);
    expect(ranked.map((r) => r.title)).toEqual([
      'My Cloud Item',
      'TB Cached Usenet',
      'TB Cached Torrent',
      'Easynews Hit',
      'RD Torrent',
    ]);

    const fallback = rankAndFilterResults(
      [
        { title: 'Seeded Tor', protocol: 'torrent', indexer: 'Knaben', infoHash: '3333', magnetUrl: 'magnet:?xt=urn:btih:3333', seeders: 5, sizeBytes: 2e9, resolution: '1080p', matchScore: 85 },
        { title: 'Uncached NZB', protocol: 'usenet', indexer: 'NZBFinder', downloadUrl: 'https://nf/2', cacheHash: 'u2', sizeBytes: 2e9, resolution: '1080p', matchScore: 85 },
      ],
      cfg,
      { includeUncachedFallback: true }
    );
    expect(fallback.map((r) => r.title)).toEqual(['Uncached NZB', 'Seeded Tor']);

    const deduped = rankAndFilterResults(
      [
        { title: 'Vixen.25.04.18.Jane.Doe.2160p.MP4', protocol: 'usenet', indexer: 'NZBFinder', downloadUrl: 'https://nf/1', cacheHash: 'md5-abc', sizeBytes: 2e9, resolution: '2160p', matchScore: 90, cached: true },
        { title: 'Vixen.25.04.18.Jane.Doe.2160p.MP4', protocol: 'usenet', indexer: 'My Cloud (Usenet)', torboxId: 99, cacheHash: 'tbid:usenet:99', sizeBytes: 2e9, resolution: '2160p', matchScore: 90, cached: true, fromMyCloud: true },
      ],
      cfg
    );
    expect(deduped).toHaveLength(1);
    expect(deduped[0].fromMyCloud).toBe(true);
  });
});

describe('Torrents-CSV, Sukebei RSS, Knaben widened categories, and BitSearch removal', () => {
  it('removed searchBitsearch export', () => {
    expect('searchBitsearch' in torrents).toBe(false);
  });

  it('blocks non-adult Hollywood hits from Torrents-CSV and parses Sukebei RSS XML', async () => {
    const movie: NormalizedMediaItem = {
      id: 'm1',
      source: 'tpdb',
      kind: 'movie',
      title: 'Beyond Limits',
      date: '2020-01-01',
      performers: [],
      tags: ['Drama'],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          torrents: [
            { infohash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Beyond.Limits.2020.1080p.BluRay.x264', size_bytes: 2e9, seeders: 10 },
          ],
        }),
        { status: 200 }
      )
    );
    const csvHits = await torrents.searchTorrentsCsv('Beyond Limits', movie);
    expect(csvHits).toEqual([]);

    const scene: NormalizedMediaItem = {
      id: 's1',
      source: 'stash',
      kind: 'scene',
      title: 'Big Boobs Fun',
      date: '2025-05-01',
      site: { id: 'st', source: 'stash', name: 'Scoreland' },
      performers: [{ id: 'p1', source: 'stash', name: 'Hitomi Tanaka', gender: 'FEMALE' }],
      tags: ['Busty'],
    };
    const parsed = torrents.parseSukebeiRssXml(
      `<rss xmlns:nyaa="https://sukebei.nyaa.si/xmlns/nyaa"><channel><item>
        <title>Scoreland.25.05.01.Hitomi.Tanaka.Big.Boobs.Fun.1080p.mp4</title>
        <nyaa:infoHash>bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</nyaa:infoHash>
        <nyaa:size>1.5 GiB</nyaa:size>
        <nyaa:seeders>12</nyaa:seeders>
      </item></channel></rss>`,
      scene
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].indexer).toBe('Sukebei');
    expect(parsed[0].seeders).toBe(12);
    expect(parsed[0].sizeBytes).toBe(Math.round(1.5 * 1024 ** 3));
  });

  it('requests widened [5000000, 2000000] categories on Knaben for full movies', async () => {
    let sentBody = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = String(init?.body || '');
      return new Response(JSON.stringify({ hits: [] }), { status: 200 });
    });
    const movie: NormalizedMediaItem = {
      id: 'm1',
      source: 'tpdb',
      kind: 'movie',
      title: 'MILF Jugs 9',
      performers: [],
      tags: ['MILF'],
    };
    await torrents.searchKnaben('MILF Jugs 9', movie);
    expect(JSON.parse(sentBody).categories).toEqual([5000000, 2000000]);
  });
});

describe('My TorBox Cloud catalog/meta/stream & Full Movie Cache & Play NZB', () => {
  it('lists unmatched cloud items as tb:usenet:<id> with meta & direct stream playback', async () => {
    const cfg = makeConfig();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/usenet/mylist')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 501,
                name: 'Rare.Mature.DVD.2019.XXX.1080p.MP4',
                download_finished: true,
                progress: 1,
                size: 2_100_000_000,
                files: [{ id: 1, name: 'rare_mature.mp4', size: 2_100_000_000 }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/torrents/mylist')) {
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }
      return new Response('', { status: 404 });
    });

    const cat = await handleCatalog(cfg, 'series', 'tb-my-cloud');
    expect(cat.metas).toHaveLength(1);
    expect(cat.metas[0].id).toBe('tb:usenet:501');

    const meta = await handleMeta(cfg, 'tb:usenet:501');
    expect(meta.meta?.name).toContain('Rare Mature DVD');

    const streams = await handleStream(cfg, 'tb:usenet:501', 'https://addon.example', 'tok');
    expect(streams.streams).toHaveLength(1);
    expect(streams.streams[0].name).toContain('▶️ Instant Play');
    expect(streams.streams[0].description).toContain('My Cloud');
    expect(streams.streams[0].url).toContain('/tok/resolve/usenet/');
  });

  it('offers one-tap Cache & Play (NZB) on Full Movies when 0 instant streams exist', async () => {
    const cfg = makeConfig({ EASYNEWS_USERNAME: '', EASYNEWS_PASSWORD: '', REALDEBRID_API_KEY: '' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('theporndb.net/movies/')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'mov-1',
              title: 'MILF Jugs 16',
              date: '2025-01-01',
              site: { id: '6485', name: 'Score' },
              tags: [{ name: 'MILF' }, { name: 'Big Tits' }],
              posters: { large: 'https://img.example/p.jpg' },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/usenet/mylist') || url.includes('/torrents/mylist')) {
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }
      if (url.includes('/usenet/checkcached') || url.includes('/torrents/checkcached')) {
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }
      if (url.startsWith('https://nzbfinder.ws/api')) {
        return new Response(
          `<rss><channel><item>
            <title>MILF.Jugs.16.2025.XXX.1080p.WEB-DL.MP4</title>
            <enclosure url="https://nzbfinder.ws/getnzb/mj16.nzb" length="2400000000" />
            <newznab:attr name="size" value="2400000000" />
          </item></channel></rss>`,
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ hits: [], results: [], torrents: [] }), { status: 200 });
    });

    const res = await handleStream(cfg, 'tpdb:movie:mov-1', 'https://addon.example', 'tok');
    expect(res.streams.length).toBeGreaterThanOrEqual(1);
    expect(res.streams[0].name).toContain('Cache & Play (NZB)');
    expect(res.streams[0].description).toContain('~30–90s');
  });
});

describe('Reverse Usenet Discovery Radar', () => {
  it('parses scene and movie Usenet titles cleanly', () => {
    const scene = parseUsenetReleaseForLookup('MatureNL.25.05.17.Nina.Hartley.XXX.1080p.MP4-P2P');
    expect(scene.studio).toBe('MatureNL');
    expect(scene.date).toBe('2025-05-17');
    expect(scene.cleanSearchQuery).toBe('Nina Hartley');
    expect(scene.likelyMovie).toBe(false);

    const movie = parseUsenetReleaseForLookup('MILF.Jugs.16.2025.XXX.1080p.WEB-DL.MP4');
    expect(movie.likelyMovie).toBe(true);
    expect(movie.cleanSearchQuery).toBe('MILF Jugs 16');
  });

  it('rejects youth, VR, compilation, and <150MB items in runUsenetDiscoveryRadar', async () => {
    const store = new Map<string, string>();
    const fakeKv = {
      get: async (k: string, type?: string) => {
        const v = store.get(k);
        if (!v) return null;
        return type === 'json' ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
    } as unknown as KVNamespace;

    const cfg = makeConfig();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('nzbfinder.ws/api') || url.includes('ninjacentral.co.za/api')) {
        return new Response(
          `<rss><channel>
            <item><title>Barely.Legal.Teen.18.XXX.1080p.MP4</title><enclosure url="https://nf/1" length="1500000000" /></item>
            <item><title>MatureNL.VR180.Oculus.XXX.2160p</title><enclosure url="https://nf/2" length="3000000000" /></item>
            <item><title>Mature.Best.Of.Compilation.Pack.XXX.1080p</title><enclosure url="https://nf/3" length="5000000000" /></item>
            <item><title>Short.Mature.Clip.XXX.720p</title><enclosure url="https://nf/4" length="50000000" /></item>
          </channel></rss>`,
          { status: 200 }
        );
      }
      if (url.includes('/usenet/mylist') || url.includes('/torrents/mylist')) {
        return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const res = await runUsenetDiscoveryRadar(cfg, fakeKv, {
      indexerName: 'NZBFinder',
      query: 'Mature',
      maxQueues: 1,
    });
    expect(res.scanned).toBe(4);
    expect(res.skippedYouthOrJunk).toBe(4);
    expect(res.matched).toBe(0);
    expect(res.queued).toBe(0);
  });
});

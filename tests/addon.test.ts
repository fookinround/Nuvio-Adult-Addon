import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeUserConfig } from '../src/config/env';
import app from '../src/index';
import type { Env } from '../src/types/config';
import { md5Hex } from '../src/utils/crypto';

const baseEnv: Env = {
  ADDON_NAME: 'Nuvio Adult Test',
  ACCESS_TOKEN: 'secret-token-123',
  SIGNING_SECRET: 'hmac-signing-secret',
  TPDB_BASE_URL: 'https://api.theporndb.net',
  TPDB_API_KEY: 'tpdb-key',
  STASHDB_URL: 'https://stashdb.org/graphql',
  STASHDB_API_KEY: 'stash-key',
  TORBOX_BASE_URL: 'https://api.torbox.app/v1/api',
  TORBOX_API_KEY: 'torbox-key',
  NZBFINDER_URL: 'https://nzbfinder.ws/api',
  NZBFINDER_API_KEY: 'nzbf-key',
  TREASUREMAPS_URL: 'https://treasuremaps.example/api',
  TREASUREMAPS_API_KEY: 'tm-key',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Nuvio Adult Addon HTTP routes', () => {
  it('enforces ACCESS_TOKEN and returns CORS headers on manifest.json', async () => {
    const unauthorized = await app.request('http://localhost/manifest.json', {}, baseEnv);
    expect(unauthorized.status).toBe(401);

    const authorized = await app.request(
      'http://localhost/secret-token-123/manifest.json',
      {},
      baseEnv
    );
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get('access-control-allow-origin')).toBe('*');

    const manifest = (await authorized.json()) as {
      id: string;
      catalogs: Array<{ id: string }>;
      behaviorHints: { adult: boolean };
    };
    expect(manifest.id).toBe('com.nuvio.adult.addon');
    expect(manifest.behaviorHints.adult).toBe(true);
    expect(manifest.catalogs.map((c) => c.id)).toEqual([
      'stash-fav-scenes',
      'stash-fav-performers',
      'stash-fav-studios',
      'tpdb-scenes',
      'stash-tags',
      'tpdb-studios',
      'tpdb-performers',
    ]);
  });

  it('serves /configure HTML and /health status', async () => {
    const healthRes = await app.request('http://localhost/health', {}, baseEnv);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; providers: Record<string, boolean> };
    expect(health.ok).toBe(true);
    expect(health.providers.tpdb).toBe(true);
    expect(health.providers.torbox).toBe(true);
    expect(health.providers.nzbfinder).toBe(true);
    expect(health.providers.treasuremaps).toBe(true);

    const cfgRes = await app.request('http://localhost/configure', {}, baseEnv);
    expect(cfgRes.status).toBe(200);
    const html = await cfgRes.text();
    expect(html).toContain('Nuvio Adult Test');
    expect(html).toContain('Copy Manifest URL');
  });

  it('maps a TPDB Performer into a Stremio series with year-grouped scene episodes', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/performers/perf-42')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'perf-42',
              name: 'Jane Doe',
              image: 'https://cdn.tpdb.test/jane.jpg',
              bio: 'Award-winning performer.',
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/scenes') && url.includes('performer_id=perf-42')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'sc-1',
                title: 'Midnight Poolside',
                date: '2025-04-18',
                duration: 2400,
                poster: 'https://cdn.tpdb.test/sc-1.jpg',
                site: { id: 's1', name: 'Vixen' },
                performers: [{ id: 'perf-42', name: 'Jane Doe' }],
              },
              {
                id: 'sc-2',
                title: 'Sunset Terrace',
                date: '2024-11-02',
                duration: 1800,
                poster: 'https://cdn.tpdb.test/sc-2.jpg',
                site: { id: 's2', name: 'Blacked' },
                performers: [{ id: 'perf-42', name: 'Jane Doe' }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const res = await app.request(
      'http://localhost/secret-token-123/meta/series/tpdb:performer:perf-42.json',
      {},
      baseEnv
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      meta: {
        id: string;
        type: string;
        name: string;
        poster: string;
        videos: Array<{ id: string; season: number; episode: number; thumbnail: string }>;
      };
    };
    expect(body.meta.type).toBe('series');
    expect(body.meta.name).toBe('Jane Doe');
    expect(body.meta.poster).toBe('https://cdn.tpdb.test/jane.jpg');
    expect(body.meta.videos).toHaveLength(2);
    expect(body.meta.videos[0]).toMatchObject({
      id: 'tpdb:scene:sc-1',
      season: 2025,
      episode: 1,
      thumbnail: 'https://cdn.tpdb.test/sc-1.jpg',
    });
    expect(body.meta.videos[1]).toMatchObject({
      id: 'tpdb:scene:sc-2',
      season: 2024,
      episode: 1,
    });
  });

  it('queries NZBFinder + Treasure Maps, checks TorBox cache, and resolves signed URL via 302 redirect', async () => {
    const nzbUrl = 'https://nzbfinder.ws/getnzb/xyz789.nzb';
    const nzbHash = md5Hex(nzbUrl);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('api.theporndb.net/scenes/sc-1')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'sc-1',
              title: 'Midnight Poolside',
              date: '2025-04-18',
              poster: 'https://cdn.tpdb.test/sc-1.jpg',
              site: { id: 's1', name: 'Vixen' },
              performers: [{ id: 'perf-42', name: 'Jane Doe' }],
            },
          }),
          { status: 200 }
        );
      }

      if (url.startsWith('https://nzbfinder.ws/api')) {
        return new Response(
          `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
            <item>
              <title>Vixen.25.04.18.Jane.Doe.Midnight.Poolside.2160p.HEVC.MP4</title>
              <link>${nzbUrl}</link>
              <newznab:attr name="size" value="3221225472" />
            </item>
          </channel></rss>`,
          { status: 200 }
        );
      }

      if (url.startsWith('https://treasuremaps.example/api')) {
        return new Response(`<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`, {
          status: 200,
        });
      }

      if (url.includes('/usenet/checkcached')) {
        return new Response(
          JSON.stringify({ success: true, data: { [nzbHash]: { name: 'cached' } } }),
          { status: 200 }
        );
      }

      if (url === nzbUrl) {
        return new Response('<nzb><file subject="video.mp4"/></nzb>', { status: 200 });
      }

      if (url.includes('/usenet/createusenetdownload')) {
        return new Response(JSON.stringify({ success: true, data: { usenetdownload_id: 999 } }), {
          status: 200,
        });
      }

      if (url.includes('/usenet/mylist')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 999,
                name: 'Vixen.25.04.18.Jane.Doe.Midnight.Poolside.2160p.HEVC.MP4',
                download_finished: true,
                cached: true,
                files: [
                  { id: 10, name: 'info.nfo', size: 1024 },
                  { id: 11, name: 'Vixen.25.04.18.Jane.Doe.2160p.mp4', size: 3221225472 },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('/usenet/requestdl')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: 'https://cdn.torbox.app/stream/direct-video.mp4',
          }),
          { status: 200 }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const cfgSegment = encodeUserConfig({ accessToken: 'secret-token-123' });
    const streamRes = await app.request(
      `http://localhost/${cfgSegment}/stream/movie/tpdb:scene:sc-1.json`,
      {},
      baseEnv
    );
    expect(streamRes.status).toBe(200);
    const streamBody = (await streamRes.json()) as {
      streams: Array<{ name: string; description: string; url: string }>;
    };
    expect(streamBody.streams).toHaveLength(1);
    expect(streamBody.streams[0].name).toContain('⚡ TorBox Usenet');
    expect(streamBody.streams[0].name).toContain('2160p');
    expect(streamBody.streams[0].description).toContain('NZBFinder');

    // Follow the signed /resolve URL
    const resolveRes = await app.request(streamBody.streams[0].url, {}, baseEnv);
    expect(resolveRes.status).toBe(302);
    expect(resolveRes.headers.get('location')).toBe('https://cdn.torbox.app/stream/direct-video.mp4');
  });

  it('resolves Prowlarr torrent results through Real-Debrid via /resolve/rd', async () => {
    const rdEnv: Env = {
      ...baseEnv,
      REALDEBRID_BASE_URL: 'https://api.real-debrid.com/rest/1.0',
      REALDEBRID_API_KEY: 'rd-key',
      PROWLARR_URL: 'https://prowlarr.example',
      PROWLARR_API_KEY: 'prowlarr-key',
      NZBFINDER_API_KEY: '',
      TREASUREMAPS_API_KEY: '',
    };

    let selected = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('api.theporndb.net/scenes/sc-rd')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'sc-rd',
              title: 'Midnight Poolside',
              date: '2025-04-18',
              site: { id: 's1', name: 'Vixen' },
              performers: [{ id: 'perf-42', name: 'Jane Doe' }],
            },
          }),
          { status: 200 }
        );
      }

      if (url.startsWith('https://prowlarr.example/api/v1/search')) {
        return new Response(
          JSON.stringify([
            {
              title: 'Vixen.25.04.18.Jane.Doe.Midnight.Poolside.1080p.MP4',
              protocol: 'torrent',
              indexer: 'PornoLab',
              infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              size: 2147483648,
              seeders: 42,
            },
          ]),
          { status: 200 }
        );
      }

      if (url.includes('/torrents/checkcached')) {
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }

      if (url.includes('api.real-debrid.com/rest/1.0/torrents/addMagnet')) {
        return new Response(JSON.stringify({ id: 'RD123ABC' }), { status: 200 });
      }

      if (url.includes('api.real-debrid.com/rest/1.0/torrents/selectFiles/RD123ABC')) {
        selected = true;
        return new Response(null, { status: 204 });
      }

      if (url.includes('api.real-debrid.com/rest/1.0/torrents/info/RD123ABC')) {
        return new Response(
          JSON.stringify({
            id: 'RD123ABC',
            filename: 'Vixen.25.04.18.Jane.Doe.1080p.mp4',
            status: selected ? 'downloaded' : 'waiting_files_selection',
            progress: selected ? 100 : 0,
            files: [
              { id: 1, path: '/info.txt', bytes: 512, selected: 0 },
              { id: 2, path: '/Vixen.25.04.18.Jane.Doe.1080p.mp4', bytes: 2147483648, selected: 1 },
            ],
            links: selected ? ['https://real-debrid.com/d/HOSTERLINK'] : [],
          }),
          { status: 200 }
        );
      }

      if (url.includes('api.real-debrid.com/rest/1.0/unrestrict/link')) {
        return new Response(
          JSON.stringify({ download: 'https://cdn.real-debrid.com/d/direct-rd-video.mp4' }),
          { status: 200 }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const streamRes = await app.request(
      'http://localhost/secret-token-123/stream/movie/tpdb:scene:sc-rd.json',
      {},
      rdEnv
    );
    expect(streamRes.status).toBe(200);
    const streamBody = (await streamRes.json()) as {
      streams: Array<{ name: string; url: string }>;
    };

    const rdStream = streamBody.streams.find((s) => s.name.includes('Real-Debrid'));
    expect(rdStream).toBeDefined();
    expect(rdStream!.url).toContain('/resolve/rd/');

    const resolveRes = await app.request(rdStream!.url, {}, rdEnv);
    expect(resolveRes.status).toBe(302);
    expect(resolveRes.headers.get('location')).toBe(
      'https://cdn.real-debrid.com/d/direct-rd-video.mp4'
    );

    const resolveJsonRes = await app.request(`${rdStream!.url}?format=json`, {}, rdEnv);
    expect(resolveJsonRes.status).toBe(200);
    const resolveJson = (await resolveJsonRes.json()) as { url: string };
    expect(resolveJson.url).toBe('https://cdn.real-debrid.com/d/direct-rd-video.mp4');
  });

  it('serves the private iPad Web App (PWA) behind ACCESS_TOKEN', async () => {
    const unauth = await app.request('http://localhost/app', {}, baseEnv);
    expect(unauth.status).toBe(401);

    const appRes = await app.request('http://localhost/secret-token-123/app', {}, baseEnv);
    expect(appRes.status).toBe(200);
    const html = await appRes.text();
    expect(html).toContain('Media Hub');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('outplayer://');
    expect(html).toContain('vlc-x-callback://');
    expect(html).toContain('infuse://');

    const manifestRes = await app.request(
      'http://localhost/secret-token-123/app/manifest.webmanifest',
      {},
      baseEnv
    );
    expect(manifestRes.status).toBe(200);
    const pwa = (await manifestRes.json()) as { name: string; start_url: string; display: string };
    expect(pwa.name).toBe('Media Hub');
    expect(pwa.start_url).toBe('/secret-token-123/app');
    expect(pwa.display).toBe('standalone');

    const iconRes = await app.request(
      'http://localhost/secret-token-123/app/icon.svg',
      {},
      baseEnv
    );
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get('content-type')).toContain('image/svg+xml');
  });
});


import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { decodeUserConfig, isAuthorized, resolveConfig } from './config/env';
import { TorBoxClient } from './debrid/torbox';
import { handleCatalog } from './handlers/catalog';
import { renderConfigurePage } from './handlers/configure';
import {
  buildDashboardData,
  renderDashboardPage,
  searchNewznabForDashboard,
} from './handlers/dashboard';
import { buildManifest } from './handlers/manifest';
import { handleMeta } from './handlers/meta';
import { handleResolve } from './handlers/resolve';
import { handleStream, prefetchStreamsForScene } from './handlers/stream';
import { EASYNEWS_PINNED_FARM } from './indexers/easynews';
import { getConfiguredNewznabIndexers, getNewznabIndexerStatus } from './indexers/newznab';
import { mediaItemToMetaPreview, MetadataService } from './providers/metadata';
import type { Env, ResolvedConfig } from './types/config';
import type { MetaPreview } from './types/stremio';
import {
  loadVerifiedLibrary,
  resetRejectedScenes,
  revalidateLegacyScenes,
  runBackgroundHarvest,
} from './utils/library';
import {
  loadVerifiedMovies,
  resetRejectedMovies,
  revalidateLegacyMovies,
  runMovieHarvest,
} from './utils/moviesLibrary';
import { backfillCloudMetadata } from './utils/cloudMeta';
import { runDailyCloudRetention, runOpenConnectPrewarm } from './utils/openConnect';
import { evictIndexedStreams } from './utils/playableIndex';
import {
  ackBackupQueueItems,
  addToMyList,
  addToWantlist,
  hideMediaId,
  loadTasteProfile,
  recordScenePlay,
  removeFromMyList,
  removeFromWantlist,
} from './utils/profile';
import { runUsenetDiscoveryRadar } from './utils/usenetRadar';

const app = new Hono<{ Bindings: Env }>();

// Required by Stremio Web and Nuvio clients
app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })
);

function getAuthorizedConfig(
  c: Context<{ Bindings: Env }>,
  rawConfigSegment?: string
): { config: ResolvedConfig; prefix: string } | null {
  const userConfig = decodeUserConfig(rawConfigSegment);
  if (!isAuthorized(c.env, userConfig, rawConfigSegment)) {
    return null;
  }
  return {
    config: resolveConfig(c.env, userConfig),
    prefix: rawConfigSegment || '',
  };
}

app.get('/health', (c) => {
  const cfg = resolveConfig(c.env, {});
  return c.json({
    ok: true,
    name: cfg.addonName,
    easynewsFarm: EASYNEWS_PINNED_FARM,
    providers: {
      tpdb: Boolean(cfg.tpdbApiKey),
      stashdb: Boolean(cfg.stashdbApiKey),
      tmdb: Boolean(cfg.tmdbApiKey),
      torbox: Boolean(cfg.torboxApiKey),
      realdebrid: Boolean(cfg.realDebridApiKey),
      easynews: Boolean(cfg.easynewsUsername && cfg.easynewsPassword),
      nzbfinder: Boolean(cfg.nzbfinderUrl && cfg.nzbfinderApiKey),
      ninjacentral: Boolean(cfg.ninjacentralUrl && cfg.ninjacentralApiKey),
      treasuremaps: Boolean(cfg.treasuremapsUrl && cfg.treasuremapsApiKey),
      extraNewznabCount: cfg.extraNewznabIndexers.length,
      prowlarr: Boolean(cfg.prowlarrUrl && cfg.prowlarrApiKey),
    },
    accessProtected: Boolean(c.env.ACCESS_TOKEN),
  });
});

app.get('/', (c) => c.redirect('/configure'));

app.get('/configure', (c) => {
  const origin = new URL(c.req.url).origin;
  const cfg = resolveConfig(c.env, {});
  return c.html(renderConfigurePage(cfg, origin));
});

app.get('/:config/configure', (c) => {
  const origin = new URL(c.req.url).origin;
  const userConfig = decodeUserConfig(c.req.param('config'));
  const cfg = resolveConfig(c.env, userConfig);
  return c.html(renderConfigurePage(cfg, origin));
});

// Manifest routes
app.get('/manifest.json', (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  return c.json(buildManifest(auth.config));
});

app.get('/:config/manifest.json', (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  return c.json(buildManifest(auth.config));
});

// Catalog routes (root & config-prefixed, with or without extra segment)
app.get('/catalog/:type/:id/:extra', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    c.req.param('id').replace(/\.json$/i, ''),
    c.req.param('extra'),
    c.env.ADDON_PREFS
  );
  return c.json(res);
});

app.get('/catalog/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const catalogId = c.req.param('id').replace(/\.json$/i, '');
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    catalogId,
    undefined,
    c.env.ADDON_PREFS
  );
  const cc =
    catalogId === 'stash-recent-watched' || catalogId === 'tb-my-cloud' || catalogId === 'user-my-list'
      ? 'public, max-age=10, stale-while-revalidate=60'
      : 'public, max-age=30, stale-while-revalidate=300';
  return c.json(res, 200, { 'Cache-Control': cc });
});

app.get('/:config/catalog/:type/:id/:extra', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const catalogId = c.req.param('id').replace(/\.json$/i, '');
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    catalogId,
    c.req.param('extra'),
    c.env.ADDON_PREFS
  );
  const cc =
    catalogId === 'stash-recent-watched' || catalogId === 'tb-my-cloud' || catalogId === 'user-my-list'
      ? 'public, max-age=10, stale-while-revalidate=60'
      : 'public, max-age=30, stale-while-revalidate=300';
  return c.json(res, 200, { 'Cache-Control': cc });
});

app.get('/:config/catalog/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const catalogId = c.req.param('id').replace(/\.json$/i, '');
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    catalogId,
    undefined,
    c.env.ADDON_PREFS
  );
  const cc =
    catalogId === 'stash-recent-watched' || catalogId === 'tb-my-cloud' || catalogId === 'user-my-list'
      ? 'public, max-age=10, stale-while-revalidate=60'
      : 'public, max-age=30, stale-while-revalidate=300';
  return c.json(res, 200, { 'Cache-Control': cc });
});

// Meta routes (with zero-latency speculative stream prefetch on movie/scene/cloud detail open!)
function triggerMetaPrefetch(
  c: Context<{ Bindings: Env }>,
  config: ResolvedConfig,
  _type: string,
  rawId: string
) {
  const decoded = decodeURIComponent(rawId);
  const isPlayable =
    decoded.includes(':scene:') ||
    decoded.includes(':movie:') ||
    decoded.includes(':jav:') ||
    decoded.startsWith('tb:');
  if (!isPlayable) return;
  const userIp = c.req.header('CF-Connecting-IP') || undefined;
  try {
    c.executionCtx.waitUntil(prefetchStreamsForScene(config, rawId, c.env.ADDON_PREFS, userIp));
  } catch {
    // In unit tests without Cloudflare ExecutionContext, ignore
  }
}

function getSafeWaitUntil(c: Context<{ Bindings: Env }>): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return ctx ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;
  } catch {
    return undefined;
  }
}

app.get('/meta/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const type = c.req.param('type');
  const rawId = c.req.param('id');
  const res = await handleMeta(auth.config, rawId, c.env.ADDON_PREFS);
  triggerMetaPrefetch(c, auth.config, type, rawId);
  return c.json(res, 200, { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600' });
});

app.get('/:config/meta/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const type = c.req.param('type');
  const rawId = c.req.param('id');
  const res = await handleMeta(auth.config, rawId, c.env.ADDON_PREFS);
  triggerMetaPrefetch(c, auth.config, type, rawId);
  return c.json(res, 200, { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600' });
});

// Stream routes
app.get('/stream/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const origin = new URL(c.req.url).origin;
  const userIp = c.req.header('CF-Connecting-IP') || undefined;
  const res = await handleStream(auth.config, c.req.param('id'), origin, '', {
    kv: c.env.ADDON_PREFS,
    waitUntil: getSafeWaitUntil(c),
    userIp,
  });
  return c.json(res);
});

app.get('/:config/stream/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const origin = new URL(c.req.url).origin;
  const userIp = c.req.header('CF-Connecting-IP') || undefined;
  const res = await handleStream(auth.config, c.req.param('id'), origin, auth.prefix, {
    kv: c.env.ADDON_PREFS,
    waitUntil: getSafeWaitUntil(c),
    userIp,
  });
  return c.json(res);
});

// Private Backup Queue routes (for weekly Mac Backup App — protected by ACCESS_TOKEN)
app.get('/:config/backup/queue', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const profile = await loadTasteProfile(c.env.ADDON_PREFS);
  return c.json({ count: profile.backupQueue.length, items: profile.backupQueue });
});

app.post('/:config/backup/ack', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : [];
  const res = await ackBackupQueueItems(c.env.ADDON_PREFS, ids);
  return c.json({ ok: true, ...res });
});

// Lazy Debrid Resolve routes (Easynews + TorBox Cached + Real-Debrid)
async function serveResolve(c: Context<{ Bindings: Env }>, rawConfigSegment?: string) {
  const auth = getAuthorizedConfig(c, rawConfigSegment);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const existingIdParam = c.req.query('id');
  const hopParam = c.req.query('hop');
  const userIp = c.req.header('CF-Connecting-IP') || undefined;

  const result = await handleResolve({
    config: auth.config,
    protocol: c.req.param('protocol') ?? '',
    token: c.req.param('token') ?? '',
    requestUrl: c.req.url,
    userIp,
    existingId: existingIdParam || undefined,
    hop: hopParam ? Number.parseInt(hopParam, 10) || 0 : 0,
  });

  if (result.status === 302 && result.redirectUrl) {
    // Log play asynchronously in Cloudflare KV (0 ms playback latency)
    const kv = c.env.ADDON_PREFS;
    const payload = result.payload;
    if (kv && payload?.sceneId) {
      const logTask = (async () => {
        const metaSvc = new MetadataService(auth.config);
        const item = await metaSvc.getMediaItem(payload.sceneId!);
        if (!item) return;
        await recordScenePlay(kv, {
          sceneId: payload.sceneId!,
          preview: mediaItemToMetaPreview(item),
          item,
          protocol: payload.protocol,
          url: payload.url,
          magnet: payload.magnet,
          releaseTitle: payload.title,
        });
      })().catch(() => undefined);

      try {
        c.executionCtx.waitUntil(logTask);
      } catch {
        // In unit tests without Cloudflare ExecutionContext, ignore
      }
    }
    return c.redirect(result.redirectUrl, 302);
  }
  return c.json({ error: result.message || 'Resolve failed' }, result.status as 400 | 403 | 410 | 502 | 503 | 202);
}

app.get('/resolve/:protocol/:token', (c) => serveResolve(c));
app.get('/:config/resolve/:protocol/:token', (c) => serveResolve(c, c.req.param('config')));

// Private background library warmer & status (protected by ACCESS_TOKEN)
app.post('/:config/admin/warm', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const maxProbesParam = Number.parseInt(c.req.query('max') || '18', 10);
  const maxProbes = Number.isFinite(maxProbesParam) ? Math.min(24, Math.max(4, maxProbesParam)) : 18;
  const resetRejected = c.req.query('reset') === '1';
  const res = await runBackgroundHarvest(auth.config, c.env.ADDON_PREFS, { maxProbes, resetRejected });
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/warm-movies', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const maxProbesParam = Number.parseInt(c.req.query('max') || '12', 10);
  const maxProbes = Number.isFinite(maxProbesParam) ? Math.min(20, Math.max(4, maxProbesParam)) : 12;
  const resetRejected = c.req.query('reset') === '1';
  const siteId = c.req.query('siteId')?.trim() || undefined;
  const res = await runMovieHarvest(auth.config, c.env.ADDON_PREFS, { maxProbes, resetRejected, siteId });
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/usenet-radar', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const maxParam = Number.parseInt(c.req.query('max') || '1', 10);
  const maxQueues = Number.isFinite(maxParam) ? Math.min(3, Math.max(0, maxParam)) : 1;
  const indexerName = c.req.query('indexer')?.trim() || undefined;
  const query = c.req.query('q');
  const res = await runUsenetDiscoveryRadar(auth.config, c.env.ADDON_PREFS, {
    maxQueues,
    indexerName,
    query: query !== undefined ? query : undefined,
  });
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/reset-rejected', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const [scenesCleared, moviesCleared] = await Promise.all([
    resetRejectedScenes(c.env.ADDON_PREFS),
    resetRejectedMovies(c.env.ADDON_PREFS),
  ]);
  return c.json({ ok: true, scenesCleared, moviesCleared });
});

app.get('/:config/admin/library-status', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const [lib, moviesLib] = await Promise.all([
    loadVerifiedLibrary(c.env.ADDON_PREFS),
    loadVerifiedMovies(c.env.ADDON_PREFS),
  ]);
  return c.json({
    ok: true,
    totalVerified: lib.scenes.length,
    totalVerifiedMovies: moviesLib.movies.length,
    totalRejected: Object.keys(lib.rejectedIds).length,
    totalRejectedMovies: Object.keys(moviesLib.rejectedIds).length,
    pendingCount: lib.pendingCache.length,
    pendingMoviesCount: moviesLib.pendingCache.length,
    dailyCacheCount: lib.dailyCacheCount,
    dailyDiscoveryCount: lib.dailyDiscoveryCount,
    dailyMoviesCacheCount: moviesLib.dailyCacheCount,
    dailyMoviesDiscoveryCount: moviesLib.dailyDiscoveryCacheCount ?? 0,
    cursor: lib.cursor,
    updatedAt: lib.updatedAt,
  });
});

app.get('/:config/admin/tpdb-lookup', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const id = (c.req.query('id') || '').trim();
  const kind = (c.req.query('type') || 'performer-sites').trim();
  if (!id) return c.json({ error: 'missing id' }, 400);
  const { TpdbClient } = await import('./providers/tpdb');
  const tpdb = new TpdbClient(auth.config.tpdbBaseUrl, auth.config.tpdbApiKey);
  if (kind === 'performer-sites') {
    const data = await tpdb.getPerformerSite(id);
    if (!data) return c.json({ ok: false, found: false });
    const parent = (data.parent && typeof data.parent === 'object' ? data.parent : null) as Record<string, unknown> | null;
    const site = (data.site && typeof data.site === 'object' ? data.site : null) as Record<string, unknown> | null;
    return c.json({
      ok: true,
      found: true,
      id: data.id ?? data._id,
      name: data.name,
      slug: data.slug,
      parentId: parent?.id ?? parent?._id,
      parentName: parent?.name,
      siteId: site?.id ?? site?._id,
      siteName: site?.name,
      extras: data.extras,
    });
  }
  if (kind === 'sites') {
    const site = await tpdb.getSite(id);
    return c.json({ ok: Boolean(site), found: Boolean(site), site });
  }
  const performer = await tpdb.getPerformer(id);
  return c.json({ ok: Boolean(performer), found: Boolean(performer), performer });
});

app.post('/:config/admin/revalidate-scenes', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const maxParam = Number.parseInt(c.req.query('max') || '4', 10);
  const maxChecks = Number.isFinite(maxParam) ? Math.min(6, Math.max(1, maxParam)) : 4;
  const res = await revalidateLegacyScenes(auth.config, c.env.ADDON_PREFS, maxChecks);
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/revalidate-movies', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const maxParam = Number.parseInt(c.req.query('max') || '4', 10);
  const maxChecks = Number.isFinite(maxParam) ? Math.min(6, Math.max(1, maxParam)) : 4;
  const res = await revalidateLegacyMovies(auth.config, c.env.ADDON_PREFS, maxChecks);
  return c.json({ ok: true, ...res });
});

// Personal Netflix v3.0 Control Center PWA & API routes (private prefix protected)
app.get('/:config/dashboard', (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  return c.html(renderDashboardPage(auth.config, auth.prefix));
});

app.get('/:config/api/dashboard-data', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const data = await buildDashboardData(auth.config, c.env.ADDON_PREFS);
  return c.json(data);
});

app.post('/:config/api/like', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const body = (await c.req.json().catch(() => ({}))) as Partial<MetaPreview> & { remove?: boolean };
  if (!body.id) return c.json({ ok: false, error: 'Missing id' }, 400);
  if (body.remove) {
    const myList = await removeFromMyList(c.env.ADDON_PREFS, body.id);
    return c.json({ ok: true, count: myList.length });
  }
  const item: MetaPreview = {
    id: body.id,
    type: body.type || (body.id.includes(':movie:') ? 'movie' : 'series'),
    name: body.name || body.id,
    poster: body.poster,
    posterShape: body.posterShape || (body.id.includes(':movie:') ? 'poster' : 'landscape'),
    background: body.background,
    description: body.description,
    genres: body.genres,
    releaseInfo: body.releaseInfo,
  };
  const myList = await addToMyList(c.env.ADDON_PREFS, item);
  return c.json({ ok: true, count: myList.length });
});

app.post('/:config/api/hide', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const body = (await c.req.json().catch(() => ({}))) as { id?: string; evictStream?: boolean };
  if (!body.id) return c.json({ ok: false, error: 'Missing id' }, 400);
  const hiddenIds = await hideMediaId(c.env.ADDON_PREFS, body.id);
  if (body.evictStream) {
    await evictIndexedStreams(c.env.ADDON_PREFS, body.id);
  }
  return c.json({ ok: true, count: hiddenIds.length });
});

app.post('/:config/api/wantlist', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const body = (await c.req.json().catch(() => ({}))) as {
    id?: string;
    kind?: 'scene' | 'movie';
    title?: string;
    date?: string;
    studioName?: string;
    performerNames?: string[];
    remove?: boolean;
  };
  if (!body.id) return c.json({ ok: false, error: 'Missing id' }, 400);
  if (body.remove) {
    const wantlist = await removeFromWantlist(c.env.ADDON_PREFS, body.id);
    return c.json({ ok: true, count: wantlist.length });
  }
  if (!body.title) return c.json({ ok: false, error: 'Missing title' }, 400);
  const wantlist = await addToWantlist(c.env.ADDON_PREFS, {
    id: body.id,
    kind: body.kind || 'scene',
    title: body.title,
    date: body.date,
    studioName: body.studioName,
    performerNames: body.performerNames,
  });
  return c.json({ ok: true, count: wantlist.length });
});

app.get('/:config/api/search', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const q = c.req.query('q') || '';
  const results = await searchNewznabForDashboard(auth.config, q);
  const indexerStatus = Object.fromEntries(
    getConfiguredNewznabIndexers(auth.config).map((idx) => [idx.name, getNewznabIndexerStatus(idx.baseUrl)])
  );
  return c.json({ ok: true, results, indexerStatus });
});

app.post('/:config/api/precache', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const body = (await c.req.json().catch(() => ({}))) as {
    protocol?: 'usenet' | 'torrent';
    url?: string;
    magnet?: string;
    title?: string;
  };
  const torbox = new TorBoxClient(auth.config.torboxBaseUrl, auth.config.torboxApiKey);
  if (!torbox.isConfigured) return c.json({ ok: false, error: 'TorBox not configured' }, 503);
  try {
    if (body.protocol === 'torrent' || (!body.url && body.magnet)) {
      if (!body.magnet) return c.json({ ok: false, error: 'Missing magnet link' }, 400);
      const torboxId = await torbox.createTorrent(body.magnet);
      return c.json({ ok: true, protocol: 'torrent', torboxId });
    }
    if (!body.url) return c.json({ ok: false, error: 'Missing NZB url' }, 400);
    const torboxId = await torbox.createUsenetDownload(body.url, body.title);
    return c.json({ ok: true, protocol: 'usenet', torboxId });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Queue failed' }, 502);
  }
});

app.post('/:config/admin/open-connect', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await runOpenConnectPrewarm(auth.config, c.env.ADDON_PREFS, { maxUpgrades: 1 });
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/cloud-retention', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await runDailyCloudRetention(auth.config, c.env.ADDON_PREFS);
  return c.json({ ok: true, ...res });
});

app.post('/:config/admin/backfill-cloud-meta', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const limitParam = Number.parseInt(c.req.query('limit') || '15', 10);
  const limit = Number.isFinite(limitParam) ? Math.min(25, Math.max(1, limitParam)) : 15;
  const reset = c.req.query('reset') === '1';
  const res = await backfillCloudMetadata(auth.config, c.env.ADDON_PREFS, { limit, reset });
  return c.json({ ok: true, ...res });
});

export default {
  fetch: app.fetch,
  request: app.request.bind(app),
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const config = resolveConfig(env, {});
    const nowDate = new Date();
    const tick5 = Math.floor(nowDate.getTime() / (5 * 60_000));
    const runRadar = tick5 % 3 === 0;
    const runOpenConnect = tick5 % 3 === 1;
    const runCloudBackfill = tick5 % 3 === 2;
    const runRetention = nowDate.getUTCHours() === 17 && nowDate.getUTCMinutes() < 5; // 03:00 AEST daily
    ctx.waitUntil(
      (async () => {
        await Promise.all([
          runBackgroundHarvest(config, env.ADDON_PREFS, { maxProbes: 10 }),
          runMovieHarvest(config, env.ADDON_PREFS, { maxProbes: 10 }),
        ]);
        if (runRadar) {
          await runUsenetDiscoveryRadar(config, env.ADDON_PREFS, { maxQueues: 1 });
        } else if (runOpenConnect) {
          await runOpenConnectPrewarm(config, env.ADDON_PREFS, { maxUpgrades: 1 });
        } else if (runCloudBackfill) {
          await backfillCloudMetadata(config, env.ADDON_PREFS, { limit: 6 });
        }
        if (runRetention) {
          await runDailyCloudRetention(config, env.ADDON_PREFS);
        }
      })()
    );
  },
};

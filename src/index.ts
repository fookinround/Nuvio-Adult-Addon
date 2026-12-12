import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { decodeUserConfig, isAuthorized, resolveConfig } from './config/env';
import { handleCatalog } from './handlers/catalog';
import { renderConfigurePage } from './handlers/configure';
import { buildManifest } from './handlers/manifest';
import { handleMeta } from './handlers/meta';
import { handleResolve } from './handlers/resolve';
import { handleStream } from './handlers/stream';
import { buildPwaManifest, renderAppIconSvg, renderWebAppHtml } from './handlers/webapp';
import type { Env, ResolvedConfig } from './types/config';

const app = new Hono<{ Bindings: Env }>();

// Required by Stremio Web and Nuvio clients
app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'OPTIONS'],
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
    providers: {
      tpdb: Boolean(cfg.tpdbApiKey),
      stashdb: Boolean(cfg.stashdbApiKey),
      tmdb: Boolean(cfg.tmdbApiKey),
      torbox: Boolean(cfg.torboxApiKey),
      realdebrid: Boolean(cfg.realDebridApiKey),
      easynews: Boolean(cfg.easynewsUsername && cfg.easynewsPassword),
      nzbfinder: Boolean(cfg.nzbfinderUrl && cfg.nzbfinderApiKey),
      treasuremaps: Boolean(cfg.treasuremapsUrl && cfg.treasuremapsApiKey),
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
    c.req.param('extra')
  );
  return c.json(res);
});

app.get('/catalog/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    c.req.param('id').replace(/\.json$/i, '')
  );
  return c.json(res);
});

app.get('/:config/catalog/:type/:id/:extra', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    c.req.param('id').replace(/\.json$/i, ''),
    c.req.param('extra')
  );
  return c.json(res);
});

app.get('/:config/catalog/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleCatalog(
    auth.config,
    c.req.param('type'),
    c.req.param('id').replace(/\.json$/i, '')
  );
  return c.json(res);
});

// Meta routes
app.get('/meta/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleMeta(auth.config, c.req.param('id'));
  return c.json(res);
});

app.get('/:config/meta/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const res = await handleMeta(auth.config, c.req.param('id'));
  return c.json(res);
});

// Stream routes
app.get('/stream/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const origin = new URL(c.req.url).origin;
  const res = await handleStream(auth.config, c.req.param('id'), origin, '');
  return c.json(res);
});

app.get('/:config/stream/:type/:id', async (c) => {
  const auth = getAuthorizedConfig(c, c.req.param('config'));
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const origin = new URL(c.req.url).origin;
  const res = await handleStream(auth.config, c.req.param('id'), origin, auth.prefix);
  return c.json(res);
});

// Private iPad-first Streaming Web App (PWA) routes
function serveWebApp(c: Context<{ Bindings: Env }>, rawConfigSegment?: string) {
  const auth = getAuthorizedConfig(c, rawConfigSegment);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  const origin = new URL(c.req.url).origin;
  return c.html(renderWebAppHtml(auth.config, origin, auth.prefix));
}

function servePwaManifest(c: Context<{ Bindings: Env }>, rawConfigSegment?: string) {
  const auth = getAuthorizedConfig(c, rawConfigSegment);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  return c.json(buildPwaManifest(auth.prefix), 200, {
    'Content-Type': 'application/manifest+json; charset=utf-8',
  });
}

function serveAppIcon(c: Context<{ Bindings: Env }>, rawConfigSegment?: string) {
  const auth = getAuthorizedConfig(c, rawConfigSegment);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);
  return c.body(renderAppIconSvg(), 200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  });
}

app.get('/app', (c) => serveWebApp(c));
app.get('/:config/app', (c) => serveWebApp(c, c.req.param('config')));
app.get('/app/manifest.webmanifest', (c) => servePwaManifest(c));
app.get('/:config/app/manifest.webmanifest', (c) => servePwaManifest(c, c.req.param('config')));
app.get('/app/icon.svg', (c) => serveAppIcon(c));
app.get('/:config/app/icon.svg', (c) => serveAppIcon(c, c.req.param('config')));

// Lazy Debrid Resolve routes (TorBox Usenet/Torrents + Real-Debrid Torrents + Easynews)
async function serveResolve(c: Context<{ Bindings: Env }>, rawConfigSegment?: string) {
  const auth = getAuthorizedConfig(c, rawConfigSegment);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const existingIdParam = c.req.query('id');
  const hopParam = c.req.query('hop');
  const formatParam = c.req.query('format');

  const result = await handleResolve({
    config: auth.config,
    protocol: c.req.param('protocol') ?? '',
    token: c.req.param('token') ?? '',
    requestUrl: c.req.url,
    existingId: existingIdParam || undefined,
    hop: hopParam ? Number.parseInt(hopParam, 10) || 0 : 0,
  });

  if (result.status === 302 && result.redirectUrl) {
    if (formatParam === 'json') {
      return c.json({ url: result.redirectUrl });
    }
    return c.redirect(result.redirectUrl, 302);
  }
  return c.json({ error: result.message || 'Resolve failed' }, result.status as 400 | 403 | 410 | 502 | 503 | 202);
}

app.get('/resolve/:protocol/:token', (c) => serveResolve(c));
app.get('/:config/resolve/:protocol/:token', (c) => serveResolve(c, c.req.param('config')));

export default app;

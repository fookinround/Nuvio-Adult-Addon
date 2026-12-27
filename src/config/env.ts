import { z } from 'zod';
import type {
  CatalogKey,
  Env,
  ExtraNewznabIndexerConfig,
  ResolvedConfig,
  UserConfig,
} from '../types/config';

export const ALL_CATALOGS: CatalogKey[] = ['favorites', 'scenes', 'studios', 'performers'];

const userConfigSchema = z.object({
  accessToken: z.string().optional(),
  catalogs: z.array(z.enum(['favorites', 'scenes', 'studios', 'performers', 'movies', 'jav'])).optional(),
  contentFilter: z.enum(['straight', 'all']).optional(),
  sceneSort: z.enum(['trending', 'popularity', 'date']).optional(),
  cachedOnly: z.boolean().optional(),
  enableTorrents: z.boolean().optional(),
  enableRealDebrid: z.boolean().optional(),
  enableEasynews: z.boolean().optional(),
  enableProwlarr: z.boolean().optional(),
  enableStashFallback: z.boolean().optional(),
  netflixCleanMode: z.boolean().optional(),
  maxSizeGb: z.number().positive().max(200).optional(),
  minResolution: z.enum(['720p', '1080p', '2160p', 'any']).optional(),
  tpdbApiKey: z.string().optional(),
  stashdbApiKey: z.string().optional(),
  tmdbApiKey: z.string().optional(),
  torboxApiKey: z.string().optional(),
  realDebridApiKey: z.string().optional(),
  easynewsUsername: z.string().optional(),
  easynewsPassword: z.string().optional(),
  nzbfinderUrl: z.string().url().optional().or(z.literal('')),
  nzbfinderApiKey: z.string().optional(),
  ninjacentralUrl: z.string().url().optional().or(z.literal('')),
  ninjacentralApiKey: z.string().optional(),
  treasuremapsUrl: z.string().url().optional().or(z.literal('')),
  treasuremapsApiKey: z.string().optional(),
  prowlarrUrl: z.string().url().optional().or(z.literal('')),
  prowlarrApiKey: z.string().optional(),
});

function parseExtraNewznabIndexers(raw?: string): ExtraNewznabIndexerConfig[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ExtraNewznabIndexerConfig[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      const url = typeof obj.url === 'string' ? obj.url.trim().replace(/\/+$/, '') : '';
      const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
      const categories = typeof obj.categories === 'string' ? obj.categories.trim() : undefined;
      if (!name || !url || !apiKey || !/^https?:\/\//i.test(url)) continue;
      out.push({ name, url, apiKey, ...(categories ? { categories } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLen);
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeUserConfig(config: Partial<UserConfig>): string {
  const json = JSON.stringify(config);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeUserConfig(rawSegment?: string): Partial<UserConfig> {
  if (!rawSegment || rawSegment === 'default') {
    return {};
  }
  try {
    const decoded = base64UrlDecode(rawSegment);
    const parsed = JSON.parse(decoded);
    const result = userConfigSchema.safeParse(parsed);
    if (result.success) {
      return result.data;
    }
    return {};
  } catch {
    // Could be a raw access token segment rather than base64url JSON
    return { accessToken: rawSegment };
  }
}

export function isAuthorized(env: Env, userConfig: Partial<UserConfig>, rawSegment?: string): boolean {
  const required = env.ACCESS_TOKEN?.trim();
  if (!required) {
    return true;
  }
  if (userConfig.accessToken && userConfig.accessToken === required) {
    return true;
  }
  if (rawSegment && rawSegment === required) {
    return true;
  }
  return false;
}

export function resolveConfig(env: Env, userConfig: Partial<UserConfig>): ResolvedConfig {
  const catalogs =
    userConfig.catalogs && userConfig.catalogs.length > 0 ? userConfig.catalogs : ALL_CATALOGS;

  const signingSecret =
    env.SIGNING_SECRET?.trim() ||
    env.ACCESS_TOKEN?.trim() ||
    env.TORBOX_API_KEY?.trim() ||
    env.REALDEBRID_API_KEY?.trim() ||
    'nuvio-adult-addon-default-signing-key';

  return {
    addonName: env.ADDON_NAME?.trim() || 'Nuvio Adult',
    tpdbBaseUrl: (env.TPDB_BASE_URL?.trim() || 'https://api.theporndb.net').replace(/\/+$/, ''),
    tpdbApiKey: (userConfig.tpdbApiKey || env.TPDB_API_KEY || '').trim(),
    stashdbUrl: (env.STASHDB_URL?.trim() || 'https://stashdb.org/graphql').replace(/\/+$/, ''),
    stashdbApiKey: (userConfig.stashdbApiKey || env.STASHDB_API_KEY || '').trim(),
    tmdbApiKey: (userConfig.tmdbApiKey || env.TMDB_API_KEY || '').trim(),
    torboxBaseUrl: (env.TORBOX_BASE_URL?.trim() || 'https://api.torbox.app/v1/api').replace(/\/+$/, ''),
    torboxApiKey: (userConfig.torboxApiKey || env.TORBOX_API_KEY || '').trim(),
    realDebridBaseUrl: (
      env.REALDEBRID_BASE_URL?.trim() || 'https://api.real-debrid.com/rest/1.0'
    ).replace(/\/+$/, ''),
    realDebridApiKey: (userConfig.realDebridApiKey || env.REALDEBRID_API_KEY || '').trim(),
    easynewsUsername: (userConfig.easynewsUsername || env.EASYNEWS_USERNAME || '').trim(),
    easynewsPassword: (userConfig.easynewsPassword || env.EASYNEWS_PASSWORD || '').trim(),
    nzbfinderUrl: (userConfig.nzbfinderUrl || env.NZBFINDER_URL || 'https://nzbfinder.ws/api').replace(/\/+$/, ''),
    nzbfinderApiKey: (userConfig.nzbfinderApiKey || env.NZBFINDER_API_KEY || '').trim(),
    ninjacentralUrl: (
      userConfig.ninjacentralUrl ||
      env.NINJACENTRAL_URL ||
      'https://ninjacentral.co.za/api'
    ).replace(/\/+$/, ''),
    ninjacentralApiKey: (userConfig.ninjacentralApiKey || env.NINJACENTRAL_API_KEY || '').trim(),
    treasuremapsUrl: (userConfig.treasuremapsUrl || env.TREASUREMAPS_URL || '').replace(/\/+$/, ''),
    treasuremapsApiKey: (userConfig.treasuremapsApiKey || env.TREASUREMAPS_API_KEY || '').trim(),
    extraNewznabIndexers: parseExtraNewznabIndexers(env.EXTRA_NEWZNAB_INDEXERS),
    prowlarrUrl: (userConfig.prowlarrUrl || env.PROWLARR_URL || '').replace(/\/+$/, ''),
    prowlarrApiKey: (userConfig.prowlarrApiKey || env.PROWLARR_API_KEY || '').trim(),
    signingSecret,
    catalogs,
    contentFilter: userConfig.contentFilter ?? 'straight',
    sceneSort: userConfig.sceneSort ?? 'trending',
    cachedOnly: userConfig.cachedOnly ?? false,
    enableTorrents: userConfig.enableTorrents ?? true,
    enableRealDebrid: userConfig.enableRealDebrid ?? true,
    enableEasynews: userConfig.enableEasynews ?? true,
    enableProwlarr: userConfig.enableProwlarr ?? true,
    enableStashFallback: userConfig.enableStashFallback ?? true,
    netflixCleanMode: userConfig.netflixCleanMode ?? true,
    maxSizeGb: userConfig.maxSizeGb,
    minResolution: userConfig.minResolution ?? 'any',
  };
}

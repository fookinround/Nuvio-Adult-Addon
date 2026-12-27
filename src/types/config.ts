export interface ExtraNewznabIndexerConfig {
  name: string;
  url: string;
  apiKey: string;
  categories?: string;
}

export interface Env {
  // Non-secret defaults from wrangler.toml
  TPDB_BASE_URL?: string;
  STASHDB_URL?: string;
  NZBFINDER_URL?: string;
  NINJACENTRAL_URL?: string;
  TREASUREMAPS_URL?: string;
  PROWLARR_URL?: string;
  TORBOX_BASE_URL?: string;
  REALDEBRID_BASE_URL?: string;
  ADDON_NAME?: string;

  // Worker secrets
  ACCESS_TOKEN?: string;
  SIGNING_SECRET?: string;
  TPDB_API_KEY?: string;
  STASHDB_API_KEY?: string;
  TMDB_API_KEY?: string;
  TORBOX_API_KEY?: string;
  REALDEBRID_API_KEY?: string;
  NZBFINDER_API_KEY?: string;
  NINJACENTRAL_API_KEY?: string;
  TREASUREMAPS_API_KEY?: string;
  EXTRA_NEWZNAB_INDEXERS?: string;
  PROWLARR_API_KEY?: string;
  EASYNEWS_USERNAME?: string;
  EASYNEWS_PASSWORD?: string;

  // Cloudflare KV namespace for private Watch History, Taste Profile & Backup Queue
  ADDON_PREFS?: KVNamespace;
}

export type CatalogKey = 'favorites' | 'scenes' | 'studios' | 'performers' | 'movies' | 'jav';
export type ContentFilter = 'straight' | 'all';
export type SceneSort = 'trending' | 'popularity' | 'date';

export interface UserConfig {
  accessToken?: string;
  catalogs: CatalogKey[];
  contentFilter: ContentFilter;
  sceneSort: SceneSort;
  cachedOnly: boolean;
  enableTorrents: boolean;
  enableRealDebrid: boolean;
  enableEasynews: boolean;
  enableProwlarr: boolean;
  enableStashFallback: boolean;
  netflixCleanMode?: boolean;
  maxSizeGb?: number;
  minResolution?: '720p' | '1080p' | '2160p' | 'any';
  // Optional per-URL overrides (when not using Worker secrets)
  tpdbApiKey?: string;
  stashdbApiKey?: string;
  tmdbApiKey?: string;
  torboxApiKey?: string;
  realDebridApiKey?: string;
  easynewsUsername?: string;
  easynewsPassword?: string;
  nzbfinderUrl?: string;
  nzbfinderApiKey?: string;
  ninjacentralUrl?: string;
  ninjacentralApiKey?: string;
  treasuremapsUrl?: string;
  treasuremapsApiKey?: string;
  prowlarrUrl?: string;
  prowlarrApiKey?: string;
}

export interface ResolvedConfig {
  addonName: string;
  tpdbBaseUrl: string;
  tpdbApiKey: string;
  stashdbUrl: string;
  stashdbApiKey: string;
  tmdbApiKey: string;
  torboxBaseUrl: string;
  torboxApiKey: string;
  realDebridBaseUrl: string;
  realDebridApiKey: string;
  easynewsUsername: string;
  easynewsPassword: string;
  nzbfinderUrl: string;
  nzbfinderApiKey: string;
  ninjacentralUrl: string;
  ninjacentralApiKey: string;
  treasuremapsUrl: string;
  treasuremapsApiKey: string;
  extraNewznabIndexers: ExtraNewznabIndexerConfig[];
  prowlarrUrl: string;
  prowlarrApiKey: string;
  signingSecret: string;
  catalogs: CatalogKey[];
  contentFilter: ContentFilter;
  sceneSort: SceneSort;
  cachedOnly: boolean;
  enableTorrents: boolean;
  enableRealDebrid: boolean;
  enableEasynews: boolean;
  enableProwlarr: boolean;
  enableStashFallback: boolean;
  netflixCleanMode: boolean;
  maxSizeGb?: number;
  minResolution: '720p' | '1080p' | '2160p' | 'any';
}

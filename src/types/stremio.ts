export type StremioContentType = 'movie' | 'series' | 'channel' | 'tv';

export interface CatalogExtra {
  name: 'search' | 'genre' | 'skip';
  isRequired?: boolean;
  options?: string[];
  optionsLimit?: number;
}

export interface CatalogDefinition {
  type: StremioContentType;
  id: string;
  name: string;
  extra?: CatalogExtra[];
}

export interface ResourceDescriptor {
  name: 'catalog' | 'meta' | 'stream' | 'subtitles';
  types: StremioContentType[];
  idPrefixes?: string[];
}

export interface Manifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo?: string;
  background?: string;
  types: StremioContentType[];
  catalogs: CatalogDefinition[];
  resources: Array<'catalog' | 'meta' | 'stream' | 'subtitles' | ResourceDescriptor>;
  idPrefixes?: string[];
  behaviorHints?: {
    adult?: boolean;
    p2p?: boolean;
    configurable?: boolean;
    configurationRequired?: boolean;
  };
}

export interface MetaLink {
  name: string;
  category: string;
  url: string;
}

export interface MetaPreview {
  id: string;
  type: StremioContentType;
  name: string;
  poster?: string;
  posterShape?: 'square' | 'poster' | 'landscape';
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  genres?: string[];
  imdbRating?: string;
}

export interface VideoEpisode {
  id: string;
  title: string;
  released?: string;
  season?: number;
  episode?: number;
  thumbnail?: string;
  overview?: string;
  available?: boolean;
}

export interface MetaDetail extends MetaPreview {
  runtime?: string;
  released?: string;
  cast?: string[];
  director?: string[];
  writer?: string[];
  country?: string;
  links?: MetaLink[];
  videos?: VideoEpisode[];
  behaviorHints?: {
    defaultVideoId?: string;
    hasScheduledVideos?: boolean;
  };
  app_extras?: {
    cast?: Array<{
      name: string;
      character?: string;
      photo?: string;
    }>;
  };
}

export interface StreamBehaviorHints {
  notWebReady?: boolean;
  bingeGroup?: string;
  filename?: string;
  videoSize?: number;
}

export interface Stream {
  name: string;
  description: string;
  url?: string;
  externalUrl?: string;
  behaviorHints?: StreamBehaviorHints;
}

export type MediaKind = 'scene' | 'movie' | 'jav' | 'performer' | 'site';

export type MetadataSource = 'tpdb' | 'stash' | 'tmdb' | 'nzb' | 'tb';

export interface NormalizedPerformer {
  id: string;
  source: MetadataSource;
  name: string;
  creditedAs?: string;
  image?: string;
  bio?: string;
  aliases?: string[];
  gender?: string;
  country?: string;
  birthYear?: string;
}

export interface NormalizedSite {
  id: string;
  source: MetadataSource;
  name: string;
  logo?: string;
  description?: string;
  url?: string;
  network?: string;
}

export interface NormalizedMediaItem {
  id: string;
  source: MetadataSource;
  kind: 'scene' | 'movie' | 'jav';
  title: string;
  description?: string;
  date?: string; // YYYY-MM-DD
  durationSeconds?: number;
  poster?: string;
  background?: string;
  site?: NormalizedSite;
  performers: NormalizedPerformer[];
  tags: string[];
  code?: string; // JAV code or studio scene code
  trailer?: string;
}

export type IndexerProtocol = 'usenet' | 'torrent' | 'easynews';

export interface IndexerResult {
  title: string;
  protocol: IndexerProtocol;
  indexer: string;
  downloadUrl?: string; // NZB URL or torrent file URL
  magnetUrl?: string;
  infoHash?: string;
  sizeBytes: number;
  pubDate?: string;
  seeders?: number;
  // Computed fields
  resolution: '2160p' | '1080p' | '720p' | 'SD';
  codec?: string;
  container?: 'mp4' | 'mkv' | 'other';
  isCompilation?: boolean;
  isSplitScenes?: boolean;
  matchScore: number;
  cached?: boolean;
  cacheHash?: string;
  torboxId?: number;
  fileId?: number;
  fromMyCloud?: boolean;
  moovFastStart?: boolean;
}

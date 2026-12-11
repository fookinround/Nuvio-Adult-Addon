import type { ResolvedConfig } from '../types/config';
import type {
  MediaKind,
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';
import type { MetaDetail, MetaLink, MetaPreview, VideoEpisode } from '../types/stremio';
import { withEdgeCache } from '../utils/cache';
import { StashDbClient } from './stashdb';
import { TpdbClient } from './tpdb';

export interface ParsedAddonId {
  source: 'tpdb' | 'stash';
  kind: MediaKind;
  rawId: string;
}

export function buildAddonId(source: 'tpdb' | 'stash', kind: MediaKind, rawId: string): string {
  return `${source}:${kind}:${rawId}`;
}

export function parseAddonId(id: string): ParsedAddonId | null {
  const parts = id.split(':');
  if (parts.length < 3) return null;
  const [source, kind, ...rest] = parts;
  if (source !== 'tpdb' && source !== 'stash') return null;
  if (!['scene', 'movie', 'jav', 'performer', 'site'].includes(kind)) return null;
  const rawId = rest.join(':');
  if (!rawId) return null;
  return { source, kind: kind as MediaKind, rawId };
}

function formatRuntime(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const mins = Math.round(seconds / 60);
  return `${mins} min`;
}

export function mediaItemToMetaPreview(item: NormalizedMediaItem): MetaPreview {
  const prefix = item.site?.name ? `${item.site.name} — ` : '';
  return {
    id: buildAddonId(item.source, item.kind, item.id),
    type: 'movie',
    name: item.kind === 'jav' && item.code ? `[${item.code}] ${item.title}` : item.title,
    poster: item.poster,
    posterShape: item.kind === 'scene' ? 'landscape' : 'poster',
    background: item.background || item.poster,
    description: item.description || `${prefix}${item.performers.map((p) => p.name).join(', ')}`,
    releaseInfo: item.date ? item.date.slice(0, 4) : undefined,
    genres: [
      ...(item.site?.name ? [item.site.name] : []),
      ...item.tags.slice(0, 5),
    ],
  };
}

export function mediaItemToMetaDetail(item: NormalizedMediaItem): MetaDetail {
  const preview = mediaItemToMetaPreview(item);
  const links: MetaLink[] = [];

  if (item.site) {
    links.push({
      name: item.site.name,
      category: 'Studio',
      url: `stremio:///search?search=${encodeURIComponent(item.site.name)}`,
    });
  }
  for (const performer of item.performers) {
    links.push({
      name: performer.name,
      category: 'Cast',
      url: `stremio:///search?search=${encodeURIComponent(performer.name)}`,
    });
  }
  for (const tag of item.tags.slice(0, 6)) {
    links.push({
      name: tag,
      category: 'Genres',
      url: `stremio:///search?search=${encodeURIComponent(tag)}`,
    });
  }

  const descParts: string[] = [];
  if (item.site?.name) descParts.push(`Studio: ${item.site.name}`);
  if (item.date) descParts.push(`Released: ${item.date}`);
  if (item.code) descParts.push(`Code: ${item.code}`);
  if (item.performers.length) {
    descParts.push(`Performers: ${item.performers.map((p) => p.name).join(', ')}`);
  }
  if (item.description) descParts.push(`\n${item.description}`);

  return {
    ...preview,
    description: descParts.join(' • '),
    runtime: formatRuntime(item.durationSeconds),
    released: item.date ? `${item.date}T00:00:00.000Z` : undefined,
    cast: item.performers.map((p) => p.name),
    director: item.site?.name ? [item.site.name] : undefined,
    links,
  };
}

/**
 * Maps a list of scenes into Stremio series episodes grouped by release year
 * so Performers and Studios can be browsed natively in Nuvio and Stremio.
 */
export function scenesToEpisodes(scenes: NormalizedMediaItem[]): VideoEpisode[] {
  const yearCounters = new Map<number, number>();
  return scenes.map((scene) => {
    const year = scene.date ? Number.parseInt(scene.date.slice(0, 4), 10) || 2025 : 2025;
    const epNum = (yearCounters.get(year) ?? 0) + 1;
    yearCounters.set(year, epNum);

    const subtitleParts: string[] = [];
    if (scene.site?.name) subtitleParts.push(scene.site.name);
    if (scene.performers.length) {
      subtitleParts.push(scene.performers.map((p) => p.name).join(', '));
    }
    if (scene.durationSeconds) {
      subtitleParts.push(formatRuntime(scene.durationSeconds) ?? '');
    }

    return {
      id: buildAddonId(scene.source, scene.kind, scene.id),
      title: scene.title,
      season: year,
      episode: epNum,
      released: scene.date ? `${scene.date}T00:00:00.000Z` : undefined,
      thumbnail: scene.poster || scene.background,
      overview: [subtitleParts.filter(Boolean).join(' • '), scene.description]
        .filter(Boolean)
        .join('\n'),
      available: true,
    };
  });
}

export function performerToMetaPreview(p: NormalizedPerformer): MetaPreview {
  return {
    id: buildAddonId(p.source, 'performer', p.id),
    type: 'series',
    name: p.name,
    poster: p.image,
    posterShape: 'poster',
    background: p.image,
    description: p.bio || (p.aliases?.length ? `Also known as: ${p.aliases.join(', ')}` : undefined),
    releaseInfo: p.birthYear,
    genres: [p.gender, p.country].filter((v): v is string => Boolean(v)),
  };
}

export function performerToMetaDetail(
  p: NormalizedPerformer,
  scenes: NormalizedMediaItem[]
): MetaDetail {
  const preview = performerToMetaPreview(p);
  const infoLines: string[] = [];
  if (p.aliases?.length) infoLines.push(`Aliases: ${p.aliases.join(', ')}`);
  if (p.country) infoLines.push(`From: ${p.country}`);
  if (p.bio) infoLines.push(p.bio);

  return {
    ...preview,
    description: infoLines.join('\n') || `Scenes featuring ${p.name}`,
    videos: scenesToEpisodes(scenes),
  };
}

export function siteToMetaPreview(s: NormalizedSite): MetaPreview {
  return {
    id: buildAddonId(s.source, 'site', s.id),
    type: 'series',
    name: s.name,
    poster: s.logo,
    posterShape: 'square',
    background: s.logo,
    description: s.description || (s.network ? `Network: ${s.network}` : `Studio: ${s.name}`),
    genres: s.network ? [s.network] : ['Studio'],
  };
}

export function siteToMetaDetail(s: NormalizedSite, scenes: NormalizedMediaItem[]): MetaDetail {
  const preview = siteToMetaPreview(s);
  return {
    ...preview,
    background: scenes[0]?.background || scenes[0]?.poster || s.logo,
    videos: scenesToEpisodes(scenes),
  };
}

export class MetadataService {
  private readonly tpdb: TpdbClient;
  private readonly stash: StashDbClient;

  constructor(private readonly config: ResolvedConfig) {
    this.tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
    this.stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
  }

  private get useStashFallback(): boolean {
    return this.config.enableStashFallback && this.stash.isConfigured;
  }

  async listScenes(opts: { page?: number; q?: string; genre?: string }): Promise<MetaPreview[]> {
    const cacheKey = `catalog:scenes:${opts.page ?? 1}:${opts.q ?? ''}:${opts.genre ?? ''}`;
    return withEdgeCache(cacheKey, 900, async () => {
      const query = [opts.genre, opts.q].filter(Boolean).join(' ').trim() || undefined;
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listScenes({ page: opts.page, q: query });
          if (items.length > 0) return items.map(mediaItemToMetaPreview);
        } catch {
          // Fall through to StashDB
        }
      }
      if (this.useStashFallback) {
        const items = await this.stash.listScenes({ page: opts.page, q: query });
        return items.map(mediaItemToMetaPreview);
      }
      return [];
    });
  }

  async listMovies(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const cacheKey = `catalog:movies:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 900, async () => {
      if (!this.tpdb.isConfigured) return [];
      const items = await this.tpdb.listMovies({ page: opts.page, q: opts.q });
      return items.map(mediaItemToMetaPreview);
    });
  }

  async listJav(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const cacheKey = `catalog:jav:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 900, async () => {
      if (!this.tpdb.isConfigured) return [];
      const items = await this.tpdb.listJav({ page: opts.page, q: opts.q });
      return items.map(mediaItemToMetaPreview);
    });
  }

  async listPerformers(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const cacheKey = `catalog:performers:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 1800, async () => {
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listPerformers({ page: opts.page, q: opts.q });
          if (items.length > 0) return items.map(performerToMetaPreview);
        } catch {
          // Fall through
        }
      }
      if (this.useStashFallback) {
        const items = await this.stash.listPerformers({ page: opts.page, q: opts.q });
        return items.map(performerToMetaPreview);
      }
      return [];
    });
  }

  async listStudios(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const cacheKey = `catalog:studios:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 1800, async () => {
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listSites({ page: opts.page, q: opts.q });
          if (items.length > 0) return items.map(siteToMetaPreview);
        } catch {
          // Fall through
        }
      }
      if (this.useStashFallback) {
        const items = await this.stash.listStudios({ page: opts.page, q: opts.q });
        return items.map(siteToMetaPreview);
      }
      return [];
    });
  }

  async getMediaItem(addonId: string): Promise<NormalizedMediaItem | null> {
    const parsed = parseAddonId(addonId);
    if (!parsed) return null;

    return withEdgeCache(`item:${addonId}`, 1800, async () => {
      if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
        if (parsed.kind === 'scene') return this.tpdb.getScene(parsed.rawId);
        if (parsed.kind === 'movie') return this.tpdb.getMovie(parsed.rawId);
        if (parsed.kind === 'jav') return this.tpdb.getJav(parsed.rawId);
      }
      if (parsed.source === 'stash' && this.stash.isConfigured && parsed.kind === 'scene') {
        return this.stash.getScene(parsed.rawId);
      }
      return null;
    });
  }

  async getMetaDetail(addonId: string): Promise<MetaDetail | null> {
    const parsed = parseAddonId(addonId);
    if (!parsed) return null;

    return withEdgeCache(`meta:${addonId}`, 1800, async () => {
      if (parsed.kind === 'scene' || parsed.kind === 'movie' || parsed.kind === 'jav') {
        const item = await this.getMediaItem(addonId);
        return item ? mediaItemToMetaDetail(item) : null;
      }

      if (parsed.kind === 'performer') {
        if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
          const [performer, scenes] = await Promise.all([
            this.tpdb.getPerformer(parsed.rawId),
            this.tpdb.listScenes({ performerId: parsed.rawId, perPage: 50 }),
          ]);
          return performer ? performerToMetaDetail(performer, scenes) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [performer, scenes] = await Promise.all([
            this.stash.getPerformer(parsed.rawId),
            this.stash.listScenes({ performerId: parsed.rawId, perPage: 50 }),
          ]);
          return performer ? performerToMetaDetail(performer, scenes) : null;
        }
      }

      if (parsed.kind === 'site') {
        if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
          const [site, scenes] = await Promise.all([
            this.tpdb.getSite(parsed.rawId),
            this.tpdb.listScenes({ siteId: parsed.rawId, perPage: 50 }),
          ]);
          return site ? siteToMetaDetail(site, scenes) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [site, scenes] = await Promise.all([
            this.stash.getStudio(parsed.rawId),
            this.stash.listScenes({ studioId: parsed.rawId, perPage: 50 }),
          ]);
          return site ? siteToMetaDetail(site, scenes) : null;
        }
      }

      return null;
    });
  }
}

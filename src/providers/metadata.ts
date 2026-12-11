import type { ResolvedConfig } from '../types/config';
import type {
  MediaKind,
  MetadataSource,
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';
import type { MetaDetail, MetaLink, MetaPreview, VideoEpisode } from '../types/stremio';
import { withEdgeCache } from '../utils/cache';
import { isAllowedMediaItem, isAllowedPerformer, isAllowedStudio } from './filters';
import { decodeNzbMovieId, listIndexerMovies } from './indexerMovies';
import { StashDbClient } from './stashdb';
import { TmdbClient } from './tmdb';
import { TpdbClient } from './tpdb';

export interface ParsedAddonId {
  source: MetadataSource;
  kind: MediaKind;
  rawId: string;
}

export function buildAddonId(source: MetadataSource, kind: MediaKind, rawId: string): string {
  return `${source}:${kind}:${rawId}`;
}

export function parseAddonId(id: string): ParsedAddonId | null {
  const parts = id.split(':');
  if (parts.length < 3) return null;
  const [source, kind, ...rest] = parts;
  if (!['tpdb', 'stash', 'tmdb', 'nzb'].includes(source)) return null;
  if (!['scene', 'movie', 'jav', 'performer', 'site'].includes(kind)) return null;
  const rawId = rest.join(':');
  if (!rawId) return null;
  return { source: source as MetadataSource, kind: kind as MediaKind, rawId };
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
    posterShape: 'landscape',
    background: item.background || item.poster,
    description: item.description || `${prefix}${item.performers.map((p) => p.name).join(', ')}`,
    releaseInfo: item.date || undefined,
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
    posterShape: 'landscape',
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
  private readonly tmdb: TmdbClient;

  constructor(private readonly config: ResolvedConfig) {
    this.tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
    this.stash = new StashDbClient(config.stashdbUrl, config.stashdbApiKey);
    this.tmdb = new TmdbClient(config.tmdbApiKey);
  }

  private get useStashFallback(): boolean {
    return this.config.enableStashFallback && this.stash.isConfigured;
  }

  private resolveStashSort(genre?: string): 'TRENDING' | 'POPULARITY' | 'DATE' {
    const g = genre?.toLowerCase();
    if (g === 'trending') return 'TRENDING';
    if (g === 'popular') return 'POPULARITY';
    if (g === 'latest') return 'DATE';
    if (this.config.sceneSort === 'popularity') return 'POPULARITY';
    if (this.config.sceneSort === 'date') return 'DATE';
    return 'TRENDING';
  }

  private async resolveStashTagId(tagName: string): Promise<string | null> {
    if (!this.stash.isConfigured) return null;
    return withEdgeCache(`tag-id:${tagName.toLowerCase()}`, 86400, () =>
      this.stash.findTagId(tagName)
    );
  }

  async listScenesByTag(opts: { tag?: string; page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const tag = opts.tag?.trim() || 'MILF';
    const cacheKey = `v3:tag:scenes:${filter}:${tag.toLowerCase()}:${opts.page ?? 1}`;

    return withEdgeCache(cacheKey, 900, async () => {
      if (this.stash.isConfigured) {
        try {
          const tagId = await this.resolveStashTagId(tag);
          const items = await this.stash.listScenes({
            page: opts.page,
            perPage: 50,
            tagId: tagId || undefined,
            q: tagId ? undefined : tag,
            sort: 'TRENDING',
          });
          const today = new Date().toISOString().slice(0, 10);
          const allowed = items
            .filter((item) => (!item.date || item.date <= today) && isAllowedMediaItem(item, filter))
            .slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall through to TPDB text search
        }
      }
      return this.listScenes({ page: opts.page, q: tag });
    });
  }

  async listFavoriteScenes(opts: { page?: number; genre?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const rawGenre = opts.genre?.trim() || '';
    const g = rawGenre.toLowerCase();
    const isStandardFavMode =
      !g || ['all favorites', 'favorite performers', 'favorite studios', 'trending'].includes(g);
    const tagFilter = isStandardFavMode ? undefined : rawGenre;

    const favoritesMode: 'ALL' | 'PERFORMER' | 'STUDIO' =
      g === 'favorite performers'
        ? 'PERFORMER'
        : g === 'favorite studios'
          ? 'STUDIO'
          : 'ALL';
    const sort: 'TRENDING' | 'DATE' = g === 'trending' ? 'TRENDING' : 'DATE';
    const cacheKey = `v4:fav:scenes:${filter}:${favoritesMode}:${sort}:${tagFilter ?? ''}:${opts.page ?? 1}`;

    return withEdgeCache(cacheKey, 180, async () => {
      if (this.stash.isConfigured) {
        try {
          const tagId = tagFilter ? await this.resolveStashTagId(tagFilter) : null;
          const items = await this.stash.listScenes({
            page: opts.page,
            perPage: 50,
            favorites: favoritesMode,
            tagId: tagId || undefined,
            q: tagFilter && !tagId ? tagFilter : undefined,
            sort,
          });
          const today = new Date().toISOString().slice(0, 10);
          const allowed = items
            .filter((item) => (!item.date || item.date <= today) && isAllowedMediaItem(item, filter))
            .slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall back below
        }
      }
      if (tagFilter) {
        return this.listScenesByTag({ tag: tagFilter, page: opts.page });
      }
      // Graceful fallback if no favorites have been starred yet on StashDB
      if ((opts.page ?? 1) === 1) {
        return this.listScenes({ page: 1 });
      }
      return [];
    });
  }

  async listFavoritePerformers(opts: { page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const femaleOnly = filter === 'straight';
    const cacheKey = `v3:fav:performers:${filter}:${opts.page ?? 1}`;

    return withEdgeCache(cacheKey, 180, async () => {
      if (!this.stash.isConfigured) return [];
      try {
        const items = await this.stash.listPerformers({
          page: opts.page,
          perPage: 35,
          femaleOnly,
          isFavorite: true,
        });
        return items
          .filter((p) => isAllowedPerformer(p, filter))
          .slice(0, 25)
          .map(performerToMetaPreview);
      } catch {
        return [];
      }
    });
  }

  async listFavoriteStudios(opts: { page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const cacheKey = `v3:fav:studios:${filter}:${opts.page ?? 1}`;

    return withEdgeCache(cacheKey, 180, async () => {
      if (!this.stash.isConfigured) return [];
      try {
        const items = await this.stash.listStudios({
          page: opts.page,
          perPage: 35,
          isFavorite: true,
        });
        return items
          .filter((s) => isAllowedStudio(s, filter))
          .slice(0, 25)
          .map(siteToMetaPreview);
      } catch {
        return [];
      }
    });
  }

  async listScenes(opts: { page?: number; q?: string; genre?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const sort = this.resolveStashSort(opts.genre);
    const isSortGenre = ['trending', 'popular', 'latest'].includes(opts.genre?.toLowerCase() || '');
    const studioOrNiche = isSortGenre ? undefined : opts.genre;
    const cacheKey = `v2:catalog:scenes:${filter}:${sort}:${opts.page ?? 1}:${opts.q ?? ''}:${studioOrNiche ?? ''}`;

    return withEdgeCache(cacheKey, 900, async () => {
      const query = [studioOrNiche, opts.q].filter(Boolean).join(' ').trim() || undefined;
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listScenes({ page: opts.page, perPage: 40, q: query });
          const allowed = items.filter((item) => isAllowedMediaItem(item, filter)).slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall through to StashDB
        }
      }
      if (this.useStashFallback) {
        const items = await this.stash.listScenes({
          page: opts.page,
          perPage: 50,
          q: query,
          sort,
        });
        return items
          .filter((item) => isAllowedMediaItem(item, filter))
          .slice(0, 25)
          .map(mediaItemToMetaPreview);
      }
      return [];
    });
  }

  async listMovies(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const cacheKey = `v3:catalog:movies:${filter}:${this.tmdb.isConfigured ? 'tmdb' : 'nzb'}:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 900, async () => {
      // 1. TMDB Adult Movies (rich widescreen backdrops, cast, overview)
      if (this.tmdb.isConfigured) {
        try {
          const items = await this.tmdb.listAdultMovies({ page: opts.page, q: opts.q });
          const allowed = items.filter((item) => isAllowedMediaItem(item, filter)).slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall through to NZBFinder
        }
      }

      // 2. Direct NZBFinder Adult Movies (DVD / HD / 4K — guaranteed playable sources!)
      const nzbMovies = await listIndexerMovies(this.config, { page: opts.page, q: opts.q });
      const allowedNzb = nzbMovies.filter((item) => isAllowedMediaItem(item, filter)).slice(0, 25);
      if (allowedNzb.length > 0) return allowedNzb.map(mediaItemToMetaPreview);

      // 3. Optional TPDB fallback
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listMovies({ page: opts.page, perPage: 40, q: opts.q });
          return items
            .filter((item) => isAllowedMediaItem(item, filter))
            .slice(0, 25)
            .map(mediaItemToMetaPreview);
        } catch {
          return [];
        }
      }
      return [];
    });
  }

  async listJav(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const cacheKey = `v2:catalog:jav:${filter}:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 900, async () => {
      if (!this.tpdb.isConfigured) return [];
      const items = await this.tpdb.listJav({ page: opts.page, perPage: 40, q: opts.q });
      return items
        .filter((item) => isAllowedMediaItem(item, filter))
        .slice(0, 25)
        .map(mediaItemToMetaPreview);
    });
  }

  async listPerformers(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const femaleOnly = filter === 'straight';
    const cacheKey = `v2:catalog:performers:${filter}:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 1800, async () => {
      // StashDB has native POPULARITY + gender=FEMALE sorting, so prefer it for clean straight browsing
      if (this.useStashFallback) {
        try {
          const items = await this.stash.listPerformers({
            page: opts.page,
            perPage: 35,
            q: opts.q,
            femaleOnly,
          });
          const allowed = items.filter((p) => isAllowedPerformer(p, filter)).slice(0, 25);
          if (allowed.length > 0) return allowed.map(performerToMetaPreview);
        } catch {
          // Fall through to TPDB
        }
      }
      if (this.tpdb.isConfigured) {
        const items = await this.tpdb.listPerformers({ page: opts.page, perPage: 40, q: opts.q });
        return items
          .filter((p) => isAllowedPerformer(p, filter))
          .slice(0, 25)
          .map(performerToMetaPreview);
      }
      return [];
    });
  }

  async listStudios(opts: { page?: number; q?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const cacheKey = `v2:catalog:studios:${filter}:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 1800, async () => {
      // For the default Studios shelf (page 1, no search), show curated popular straight studios with logos
      if (!opts.q && (opts.page ?? 1) === 1 && filter === 'straight' && this.useStashFallback) {
        try {
          const curated = await this.stash.listPopularStudios();
          const allowed = curated.filter((s) => isAllowedStudio(s, filter));
          if (allowed.length > 0) return allowed.map(siteToMetaPreview);
        } catch {
          // Fall through
        }
      }
      if (this.useStashFallback) {
        try {
          const items = await this.stash.listStudios({ page: opts.page, q: opts.q });
          const allowed = items.filter((s) => isAllowedStudio(s, filter)).slice(0, 25);
          if (allowed.length > 0) return allowed.map(siteToMetaPreview);
        } catch {
          // Fall through
        }
      }
      if (this.tpdb.isConfigured) {
        const items = await this.tpdb.listSites({ page: opts.page, q: opts.q });
        return items
          .filter((s) => isAllowedStudio(s, filter))
          .slice(0, 25)
          .map(siteToMetaPreview);
      }
      return [];
    });
  }

  async getMediaItem(addonId: string): Promise<NormalizedMediaItem | null> {
    const parsed = parseAddonId(addonId);
    if (!parsed) return null;

    if (parsed.source === 'nzb' && parsed.kind === 'movie') {
      return decodeNzbMovieId(parsed.rawId);
    }

    return withEdgeCache(`item:${addonId}`, 1800, async () => {
      if (parsed.source === 'tmdb' && parsed.kind === 'movie' && this.tmdb.isConfigured) {
        return this.tmdb.getMovie(parsed.rawId);
      }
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
    const filter = this.config.contentFilter;

    return withEdgeCache(`v2:meta:${filter}:${addonId}`, 1800, async () => {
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
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter));
          return performer ? performerToMetaDetail(performer, filtered) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [performer, scenes] = await Promise.all([
            this.stash.getPerformer(parsed.rawId),
            this.stash.listScenes({ performerId: parsed.rawId, perPage: 50, sort: 'DATE' }),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter));
          return performer ? performerToMetaDetail(performer, filtered) : null;
        }
      }

      if (parsed.kind === 'site') {
        if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
          const [site, scenes] = await Promise.all([
            this.tpdb.getSite(parsed.rawId),
            this.tpdb.listScenes({ siteId: parsed.rawId, perPage: 50 }),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter));
          return site ? siteToMetaDetail(site, filtered) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [site, scenes] = await Promise.all([
            this.stash.getStudio(parsed.rawId),
            this.stash.listScenes({ studioId: parsed.rawId, perPage: 50, sort: 'DATE' }),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter));
          return site ? siteToMetaDetail(site, filtered) : null;
        }
      }

      return null;
    });
  }
}

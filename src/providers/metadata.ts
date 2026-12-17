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
import { filterInstantPlayableScenes } from '../utils/playability';
import {
  getTopPreferenceTags,
  getTopWatchedPerformerIds,
  getTopWatchedStudioIds,
  type TasteProfile,
} from '../utils/profile';
import {
  isAllowedMediaItem,
  isAllowedPerformer,
  isAllowedStudio,
  isFemaleGender,
  tasteBoostScore,
  type MediaFilterOptions,
} from './filters';
import { decodeNzbMovieId, listIndexerMovies } from './indexerMovies';
import { StashDbClient } from './stashdb';
import { TmdbClient } from './tmdb';
import { TpdbClient } from './tpdb';

const HOME_FILTER_OPTS: MediaFilterOptions = { minDurationSeconds: 900, minYear: 2012 };
const DETAIL_FILTER_OPTS: MediaFilterOptions = { minYear: 2012 };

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

/**
 * Strips noisy episode/site codes like `- S43:E2`, `S12E04`, `[ABC-123]`, or `#12345` for cleaner cards.
 */
export function cleanSceneTitle(raw: string): string {
  const cleaned = raw
    .replace(/\s*[-–—|]\s*S\d{1,3}\s*[:.]?\s*E\d{1,3}\b/gi, '')
    .replace(/\bS\d{1,3}\s*[:.]?\s*E\d{1,3}\b/gi, '')
    .replace(/^\s*\[[A-Z0-9-]{3,16}\]\s*/i, '')
    .replace(/\s*#\d{3,7}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || raw.trim();
}

/**
 * Frames any studio logo into an exact 800x450 (16:9) PNG on pure black (#000000)
 * using fit=contain so wide/square logos blend seamlessly into Nuvio's dark OLED cards without cropping.
 */
export function frameStudioLogoUrl(logoUrl?: string): string | undefined {
  if (!logoUrl || !/^https?:\/\//i.test(logoUrl)) return logoUrl;
  if (logoUrl.includes('wsrv.nl/')) return logoUrl;
  const enc = encodeURIComponent(logoUrl);
  return `https://wsrv.nl/?url=${enc}&w=800&h=450&fit=contain&cbg=000000&output=png&default=${enc}`;
}

/**
 * Frames any scene/performer backdrop into an ultra-wide 1600x640 (2.5:1) WebP on pure black (#000000)
 * using fit=contain so Nuvio's iPad Home Hero (which crops to ~2.5:1 with TopCenter alignment
 * and 1.14x parallax zoom) shows the entire scene cleanly instead of cropping into tops of heads.
 */
export function frameHeroBackdropUrl(imageUrl?: string): string | undefined {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return imageUrl;
  if (imageUrl.includes('wsrv.nl/')) return imageUrl;
  const enc = encodeURIComponent(imageUrl);
  return `https://wsrv.nl/?url=${enc}&w=1600&h=640&fit=contain&cbg=000000&output=webp&q=85&default=${enc}`;
}

/**
 * Formats any Full Movie cover into a crisp 2:3 vertical DVD box poster (500x750 WebP)
 * using wsrv.nl attention-aware smart crop so square/wide covers look like true portrait posters.
 */
export function frameMoviePosterUrl(posterUrl?: string): string | undefined {
  if (!posterUrl || !/^https?:\/\//i.test(posterUrl)) return undefined;
  if (posterUrl.includes('wsrv.nl/')) return posterUrl;
  const enc = encodeURIComponent(posterUrl);
  return `https://wsrv.nl/?url=${enc}&w=500&h=750&fit=cover&a=attention&output=webp&q=85&default=${enc}`;
}

/**
 * Normalizes a Full Movie title for deduplication (so duplicate TPDB editions of the same title
 * never appear twice in a row).
 */
export function normalizeMovieTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\b(vol\.?|volume|part|pt\.?)\s*/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Cross-provider scene deduplication key (normalizes title across StashDB and ThePornDB
 * so identical scenes from both databases never appear twice).
 */
export function normalizeSceneDedupKey(title: string): string {
  return cleanSceneTitle(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function dedupeMediaItems(items: NormalizedMediaItem[]): NormalizedMediaItem[] {
  const seenKeys = new Set<string>();
  const seenDatePerformer = new Set<string>();
  const out: NormalizedMediaItem[] = [];

  for (const item of items) {
    const titleKey = normalizeSceneDedupKey(item.title);
    if (titleKey.length >= 6 && seenKeys.has(titleKey)) continue;

    // Also catch near-identical titles on the same release date with the same lead female performer
    const leadFemale = femaleOnlyPerformers(item.performers)[0]?.name
      ?.toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    const dpKey =
      item.date && leadFemale && titleKey.length >= 4
        ? `${item.date}|${leadFemale}|${titleKey.slice(0, 14)}`
        : '';
    if (dpKey && seenDatePerformer.has(dpKey)) continue;

    if (titleKey.length >= 6) seenKeys.add(titleKey);
    if (dpKey) seenDatePerformer.add(dpKey);
    out.push(item);
  }
  return out;
}

function femaleOnlyPerformers(performers: NormalizedPerformer[]): NormalizedPerformer[] {
  const females = performers.filter((p) => !p.gender || isFemaleGender(p.gender));
  return females;
}

function capPerformerRepetition(items: NormalizedMediaItem[], maxPerPerformer = 2): NormalizedMediaItem[] {
  const counts = new Map<string, number>();
  const result: NormalizedMediaItem[] = [];
  for (const item of items) {
    const lead = femaleOnlyPerformers(item.performers)[0];
    if (!lead) {
      result.push(item);
      continue;
    }
    const key = lead.id || lead.name.toLowerCase();
    const cur = counts.get(key) ?? 0;
    if (cur >= maxPerPerformer) continue;
    counts.set(key, cur + 1);
    result.push(item);
  }
  return result;
}

const FILLER_DISPLAY_TAGS = new Set([
  'hardcore',
  'vaginal',
  'vaginal sex',
  'sex',
  'caucasian',
  'white',
  'average',
  'shaved',
  'shaved pussy',
  'trimmed',
  'trimmed pussy',
  'indoors',
  'bedroom',
  'couch',
  'sofa',
  'bed',
  'straight',
  'heterosexual',
  'one on one',
  '1 on 1',
  'athletic',
  'medium tits',
  'tattoos',
  'tattoo',
  'piercing',
  'piercings',
]);

/**
 * Surfaces meaningful, descriptive tags first (filtering out generic filler like "Indoors" or "Caucasian")
 * so Nuvio's 4-tag Detail Hero strip and Tags line are genuinely useful.
 */
export function prioritizeDisplayTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const primary: string[] = [];
  const fallback: string[] = [];
  for (const raw of tags) {
    const t = raw.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (FILLER_DISPLAY_TAGS.has(key)) {
      fallback.push(t);
    } else {
      primary.push(t);
    }
  }
  return primary.length > 0 ? primary : fallback;
}

export function mediaItemToMetaPreview(item: NormalizedMediaItem): MetaPreview {
  const females = femaleOnlyPerformers(item.performers);
  const title = item.kind === 'jav' && item.code ? `[${item.code}] ${item.title}` : cleanSceneTitle(item.title);
  const displayTags = prioritizeDisplayTags(item.tags);
  // Cast first, then Studio & Runtime (e.g. "Dee Williams • Mom Swap • 34 min")
  const summaryParts = [
    females.length ? females.map((p) => p.name).join(', ') : undefined,
    item.site?.name,
    formatRuntime(item.durationSeconds),
  ].filter(Boolean);

  const isMovie = item.kind === 'movie';
  return {
    id: buildAddonId(item.source, item.kind, item.id),
    type: isMovie ? 'movie' : 'series',
    name: title,
    poster: isMovie ? frameMoviePosterUrl(item.poster) : item.poster,
    posterShape: isMovie ? 'poster' : 'landscape',
    background: frameHeroBackdropUrl(item.background || item.poster),
    description: summaryParts.join(' • ') || item.description,
    releaseInfo: item.date || undefined,
    genres: displayTags.length
      ? displayTags.slice(0, 6)
      : item.site?.name
        ? [item.site.name]
        : [],
  };
}

export function mediaItemToMetaDetail(item: NormalizedMediaItem): MetaDetail {
  const preview = mediaItemToMetaPreview(item);
  const females = femaleOnlyPerformers(item.performers);
  const displayTags = prioritizeDisplayTags(item.tags);
  const links: MetaLink[] = [];

  if (item.site) {
    links.push({
      name: item.site.name,
      category: 'Studio',
      url: `stremio:///search?search=${encodeURIComponent(item.site.name)}`,
    });
  }
  for (const performer of females) {
    links.push({
      name: performer.name,
      category: 'Cast',
      url: `stremio:///search?search=${encodeURIComponent(performer.name)}`,
    });
  }
  for (const tag of displayTags.slice(0, 10)) {
    links.push({
      name: tag,
      category: 'Genres',
      url: `stremio:///search?search=${encodeURIComponent(tag)}`,
    });
  }

  const descParts: string[] = [];
  if (item.site?.name) descParts.push(`Studio: ${item.site.name}`);
  if (item.date) descParts.push(`Released: ${item.date}`);
  const rt = formatRuntime(item.durationSeconds);
  if (rt) descParts.push(`Runtime: ${rt}`);
  if (females.length) {
    descParts.push(`Cast: ${females.map((p) => p.name).join(', ')}`);
  }
  if (displayTags.length) {
    descParts.push(`Tags: ${displayTags.slice(0, 12).join(', ')}`);
  }
  if (item.description) descParts.push(`\n${item.description}`);

  const isMovie = item.kind === 'movie';
  return {
    ...preview,
    description: descParts.join(' • '),
    runtime: rt,
    released: item.date ? `${item.date}T00:00:00.000Z` : undefined,
    cast: females.map((p) => p.name),
    director: item.site?.name ? [item.site.name] : undefined,
    links,
    videos: isMovie
      ? undefined
      : [
          {
            id: preview.id,
            title: `Play Scene — ${preview.name}`,
            season: 1,
            episode: 1,
            released: item.date ? `${item.date}T00:00:00.000Z` : undefined,
            thumbnail: item.poster || item.background,
            overview: preview.description,
          },
        ],
    app_extras: females.length
      ? {
          cast: females.map((p) => ({
            name: p.name,
            character: p.creditedAs && p.creditedAs !== p.name ? p.creditedAs : 'Performer',
            photo: p.image,
          })),
        }
      : undefined,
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

    const females = femaleOnlyPerformers(scene.performers);
    const subtitleParts: string[] = [];
    if (scene.site?.name) subtitleParts.push(scene.site.name);
    if (females.length) {
      subtitleParts.push(females.map((p) => p.name).join(', '));
    }
    if (scene.durationSeconds) {
      subtitleParts.push(formatRuntime(scene.durationSeconds) ?? '');
    }

    return {
      id: buildAddonId(scene.source, scene.kind, scene.id),
      title: cleanSceneTitle(scene.title),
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
    background: frameHeroBackdropUrl(p.image),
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
  const framedLogo = frameStudioLogoUrl(s.logo);
  return {
    id: buildAddonId(s.source, 'site', s.id),
    type: 'series',
    name: s.name,
    poster: framedLogo,
    posterShape: 'landscape',
    background: framedLogo,
    description: s.description || (s.network ? `Network: ${s.network}` : `Studio: ${s.name}`),
    genres: s.network ? [s.network] : ['Studio'],
  };
}

export function siteToMetaDetail(s: NormalizedSite, scenes: NormalizedMediaItem[]): MetaDetail {
  const preview = siteToMetaPreview(s);
  return {
    ...preview,
    background: frameHeroBackdropUrl(scenes[0]?.background || scenes[0]?.poster) || preview.poster,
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

  private filterAndBoostHomeScenes(
    items: NormalizedMediaItem[],
    filter: ResolvedConfig['contentFilter'],
    excludeIds?: Set<string>
  ): NormalizedMediaItem[] {
    const today = new Date().toISOString().slice(0, 10);
    const filtered = items.filter((item) => {
      if (item.date && item.date > today) return false;
      if (excludeIds && excludeIds.has(buildAddonId(item.source, item.kind, item.id))) return false;
      return isAllowedMediaItem(item, filter, HOME_FILTER_OPTS);
    });
    // Gently boost preferred tastes (MILF/Mature, Natural/Busty/Curvy, Blonde/Redhead, Group/DP)
    const boosted = filtered
      .map((item, idx) => ({ item, idx, boost: tasteBoostScore(item) }))
      .sort((a, b) => (b.boost !== a.boost ? b.boost - a.boost : a.idx - b.idx))
      .map((x) => x.item);

    return capPerformerRepetition(boosted, 2).slice(0, 25);
  }

  async listRecommendedScenes(opts: { profile: TasteProfile; page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const page = opts.page ?? 1;
    const watchedSet = new Set(opts.profile.watchedIds);
    const watchedStudioIds = getTopWatchedStudioIds(opts.profile, 2);
    const watchedPerformerIds = getTopWatchedPerformerIds(opts.profile, 2);
    const topWatchedTags = getTopPreferenceTags(opts.profile, 6);

    const histSig = [
      watchedStudioIds.join(','),
      watchedPerformerIds.join(','),
      topWatchedTags.slice(0, 4).join(',').toLowerCase(),
    ].join('|');
    const cacheKey = `v3:rec:scenes:${filter}:${histSig || 'favs'}:${page}`;

    const pool = await withEdgeCache<{
      candidates: NormalizedMediaItem[];
      latestFavIds: string[];
      favTagWeights: Record<string, number>;
    }>(cacheKey, 1800, async () => {
      if (!this.stash.isConfigured) {
        return { candidates: [], latestFavIds: [], favTagWeights: {} };
      }

      try {
        // 1. Fetch personal sources in parallel:
        //    - Page 1 of Latest from Favorites (to exclude Row #1 duplicates & extract co-stars + personal tags)
        //    - Top-rated back-catalog from Favorite Performers & Favorite Studios
        //    - Deeper chronological cuts from Favorites (page + 1)
        //    - Top watched Studios & Performers from KV play history
        const [
          latestFavs,
          favPerformerBest,
          favStudioBest,
          deeperFavs,
          ...historyLists
        ] = await Promise.all([
          this.stash.listScenes({ page: 1, perPage: 30, favorites: 'ALL', sort: 'DATE' }).catch(() => []),
          this.stash.listScenes({ page, perPage: 35, favorites: 'PERFORMER', sort: 'POPULARITY' }).catch(() => []),
          this.stash.listScenes({ page, perPage: 35, favorites: 'STUDIO', sort: 'POPULARITY' }).catch(() => []),
          this.stash.listScenes({ page: page + 1, perPage: 30, favorites: 'ALL', sort: 'DATE' }).catch(() => []),
          ...watchedPerformerIds.map((performerId) =>
            this.stash.listScenes({ page, perPage: 25, performerId, sort: 'POPULARITY' }).catch(() => [])
          ),
          ...watchedStudioIds.map((studioId) =>
            this.stash.listScenes({ page, perPage: 25, studioId, sort: 'POPULARITY' }).catch(() => [])
          ),
        ]);

        // 2. Extract frequent female co-stars AND meaningful personal tags from Favorites + Watch History
        const coStarCounts = new Map<string, number>();
        const favTagWeights: Record<string, number> = {};
        const tagCanonicalName = new Map<string, string>();
        const ignoredSeedTags = new Set([
          ...FILLER_DISPLAY_TAGS,
          'white woman',
          'white man',
          'hairless labia',
          'shaved labia',
          'trimmed labia',
          'tattooed woman',
          'tattooed man',
          'blonde woman',
          'brunette woman',
          'blowjob',
          'oral',
          'handjob',
          'missionary',
          'doggy style',
          'doggystyle',
          'cowgirl',
          'reverse cowgirl',
          'cumshot',
          'facial',
        ]);

        for (const s of [...latestFavs, ...favPerformerBest.slice(0, 15)]) {
          for (const p of femaleOnlyPerformers(s.performers)) {
            if (p.id && !watchedPerformerIds.includes(p.id)) {
              coStarCounts.set(p.id, (coStarCounts.get(p.id) ?? 0) + 1);
            }
          }
          for (const rawTag of s.tags) {
            const clean = rawTag.trim();
            const lower = clean.toLowerCase();
            if (!clean || ignoredSeedTags.has(lower)) continue;
            favTagWeights[lower] = (favTagWeights[lower] ?? 0) + 1;
            if (!tagCanonicalName.has(lower)) tagCanonicalName.set(lower, clean);
          }
        }

        const topCoStarIds = [...coStarCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([id]) => id);

        // Combine watched tags (highest priority) + top tags from favorite scenes
        const seedTagNames: string[] = [];
        const seenSeedLower = new Set<string>();
        for (const t of topWatchedTags) {
          const lower = t.toLowerCase();
          if (!ignoredSeedTags.has(lower) && !seenSeedLower.has(lower)) {
            seenSeedLower.add(lower);
            seedTagNames.push(t);
          }
        }
        const sortedFavTags = Object.entries(favTagWeights)
          .sort((a, b) => b[1] - a[1])
          .map(([lower]) => tagCanonicalName.get(lower) || lower);
        for (const t of sortedFavTags) {
          const lower = t.toLowerCase();
          if (!seenSeedLower.has(lower)) {
            seenSeedLower.add(lower);
            seedTagNames.push(t);
          }
          if (seedTagNames.length >= 3) break;
        }

        // Resolve top personal tags to StashDB tag IDs in parallel with co-star queries
        const [coStarLists, resolvedTagIds] = await Promise.all([
          topCoStarIds.length
            ? Promise.all(
                topCoStarIds.map((performerId) =>
                  this.stash.listScenes({ page, perPage: 20, performerId, sort: 'POPULARITY' }).catch(() => [])
                )
              )
            : Promise.resolve([] as NormalizedMediaItem[][]),
          Promise.all(seedTagNames.slice(0, 3).map((t) => this.resolveStashTagId(t))),
        ]);

        const validTagIds = resolvedTagIds.filter((id): id is string => Boolean(id));

        // 3. Query StashDB using the user's personal tag combinations STRICTLY within Favorites
        const tagLists: NormalizedMediaItem[][] = [];
        if (validTagIds.length >= 2) {
          const [combo12, combo13] = await Promise.all([
            this.stash
              .listScenes({
                page,
                perPage: 30,
                favorites: 'ALL',
                tagIds: [validTagIds[0], validTagIds[1]],
                tagModifier: 'INCLUDES_ALL',
                sort: 'POPULARITY',
              })
              .catch(() => []),
            validTagIds[2]
              ? this.stash
                  .listScenes({
                    page,
                    perPage: 25,
                    favorites: 'ALL',
                    tagIds: [validTagIds[0], validTagIds[2]],
                    tagModifier: 'INCLUDES_ALL',
                    sort: 'POPULARITY',
                  })
                  .catch(() => [])
              : Promise.resolve([]),
          ]);
          tagLists.push(combo12, combo13);
        } else if (validTagIds.length === 1) {
          const single = await this.stash
            .listScenes({
              page,
              perPage: 25,
              favorites: 'ALL',
              tagId: validTagIds[0],
              sort: 'POPULARITY',
            })
            .catch(() => []);
          tagLists.push(single);
        }

        // Merge & deduplicate candidates (history → favorites → personal tag combos → co-stars → deeper cuts)
        const merged: NormalizedMediaItem[] = [];
        const seen = new Set<string>();
        const allLists = [
          ...historyLists,
          favPerformerBest,
          favStudioBest,
          ...tagLists,
          ...coStarLists,
          deeperFavs,
        ];
        for (const list of allLists) {
          for (const item of list) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
        }

        const latestFavIds = latestFavs.slice(0, 25).map((s) => buildAddonId(s.source, s.kind, s.id));
        return { candidates: merged, latestFavIds, favTagWeights };
      } catch {
        return { candidates: [], latestFavIds: [], favTagWeights: {} };
      }
    });

    // Exclude already-watched scenes AND page-1 "Latest from My Favorites" items so Row #2 never duplicates Row #1
    const excludeSet = new Set<string>([...watchedSet, ...(page === 1 ? pool.latestFavIds : [])]);
    const today = new Date().toISOString().slice(0, 10);

    const eligible = pool.candidates.filter((item) => {
      if (item.date && item.date > today) return false;
      if (excludeSet.has(buildAddonId(item.source, item.kind, item.id))) return false;
      return isAllowedMediaItem(item, filter, HOME_FILTER_OPTS);
    });

    // Score each candidate by personal tag overlap + watched studios/performers + taste preferences
    const watchedTagsLower = new Map<string, number>(
      Object.entries(opts.profile.tagWeights || {}).map(([k, v]) => [k.toLowerCase(), v])
    );

    const scored = eligible
      .map((item, idx) => {
        let score = tasteBoostScore(item);

        // Watched studio affinity
        if (item.site?.id && opts.profile.studioWeights?.[item.site.id]) {
          score += Math.min(12, opts.profile.studioWeights[item.site.id].count * 4);
        }

        // Watched female performer affinity
        for (const p of femaleOnlyPerformers(item.performers)) {
          if (p.id && opts.profile.performerWeights?.[p.id]) {
            score += Math.min(15, opts.profile.performerWeights[p.id].count * 5);
          }
        }

        // Personal tag overlap (watch history tags + favorite scene tags)
        let matchedPersonalTags = 0;
        for (const tag of item.tags) {
          const lower = tag.toLowerCase();
          const histW = watchedTagsLower.get(lower);
          const favW = pool.favTagWeights[lower];
          if (histW) {
            score += Math.min(8, histW * 3);
            matchedPersonalTags++;
          } else if (favW) {
            score += Math.min(5, favW * 2);
            matchedPersonalTags++;
          }
        }
        // Bonus when a scene hits 3+ of your personal tags together
        if (matchedPersonalTags >= 3) score += 8;

        return { item, idx, score };
      })
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((x) => x.item);

    // Require verified Easynews or cached Debrid stream before showing in Recommended For You
    const topPool = capPerformerRepetition(scored, 2).slice(0, 40);
    const verified = await filterInstantPlayableScenes(topPool, this.config, {
      maxProbes: 16,
      limit: 25,
    });
    const rotated = this.rotateShuffle(verified, 30_000, 17).slice(0, 25);
    return rotated.map(mediaItemToMetaPreview);
  }

  private rotateShuffle<T>(items: T[], windowMs = 30_000, salt = 1): T[] {
    if (items.length <= 1) return items;
    const arr = [...items];
    let seed = ((Math.floor(Date.now() / windowMs) + salt) >>> 0) || 1;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  async listFavoritePopularScenes(opts: { page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const page = opts.page ?? 1;
    const cacheKey = `v1:fav:popular:pool:${filter}`;

    const pool = await withEdgeCache<NormalizedMediaItem[]>(cacheKey, 600, async () => {
      if (!this.stash.isConfigured) return [];
      try {
        const [p1, p2] = await Promise.all([
          this.stash.listScenes({ page: 1, perPage: 60, favorites: 'ALL', sort: 'POPULARITY' }).catch(() => []),
          this.stash.listScenes({ page: 2, perPage: 60, favorites: 'ALL', sort: 'POPULARITY' }).catch(() => []),
        ]);
        const merged: NormalizedMediaItem[] = [];
        const seen = new Set<string>();
        for (const s of [...p1, ...p2]) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            merged.push(s);
          }
        }
        const today = new Date().toISOString().slice(0, 10);
        return capPerformerRepetition(
          merged.filter(
            (item) =>
              (!item.date || item.date <= today) &&
              isAllowedMediaItem(item, filter, HOME_FILTER_OPTS)
          ),
          2
        );
      } catch {
        return [];
      }
    });

    if (pool.length === 0) return [];
    const rotated = this.rotateShuffle(pool, 30_000, 31);
    const start = (page - 1) * 25;
    const slice = rotated.slice(start, start + 35);
    const verified = await filterInstantPlayableScenes(slice, this.config, {
      maxProbes: 16,
      limit: 25,
    });
    return verified.map(mediaItemToMetaPreview);
  }

  async listScenesByTag(opts: {
    tag?: string;
    page?: number;
    favoritesOnly?: boolean;
  }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const tag = opts.tag?.trim() || 'MILF';
    const page = opts.page ?? 1;
    const favOnly = Boolean(opts.favoritesOnly);
    const cacheKey = `v7:tag:scenes:${favOnly ? 'favonly' : 'favfirst'}:${filter}:${tag.toLowerCase()}:${page}`;

    const items = await withEdgeCache<NormalizedMediaItem[]>(cacheKey, 900, async () => {
      if (this.stash.isConfigured) {
        try {
          const tagId = await this.resolveStashTagId(tag);
          const tagQuery = tagId ? { tagId } : { q: tag };

          // 1. Pull matching scenes from Favorite Performers & Favorite Studios FIRST
          const [favPopular, favRecent] = await Promise.all([
            this.stash
              .listScenes({ page, perPage: 45, favorites: 'ALL', sort: 'POPULARITY', ...tagQuery })
              .catch(() => []),
            this.stash
              .listScenes({ page, perPage: 35, favorites: 'ALL', sort: 'DATE', ...tagQuery })
              .catch(() => []),
          ]);

          const mergedFavs: NormalizedMediaItem[] = [];
          const seenIds = new Set<string>();
          const maxLen = Math.max(favPopular.length, favRecent.length);
          for (let i = 0; i < maxLen; i++) {
            for (const item of [favPopular[i], favRecent[i]]) {
              if (item && !seenIds.has(item.id)) {
                seenIds.add(item.id);
                mergedFavs.push(item);
              }
            }
          }

          const favAllowed = this.filterAndBoostHomeScenes(mergedFavs, filter);

          // On Home tag rows (favoritesOnly: true), NEVER mix in non-favorite scenes
          if (favOnly) {
            return favAllowed;
          }

          // On Discover/Search by Tag, backfill remaining slots by POPULARITY if fewer than 25 match
          if (favAllowed.length < 25) {
            const extra = await this.stash
              .listScenes({ page, perPage: 45, sort: 'POPULARITY', ...tagQuery })
              .catch(() => []);
            const favAddonIds = new Set(favAllowed.map((s) => buildAddonId(s.source, s.kind, s.id)));
            const backfill = this.filterAndBoostHomeScenes(extra, filter, favAddonIds);
            return capPerformerRepetition([...favAllowed, ...backfill], 2).slice(0, 25);
          }

          return favAllowed;
        } catch {
          if (favOnly) return [];
        }
      }
      return [];
    });

    if (items.length > 0) {
      if (favOnly) {
        const verified = await filterInstantPlayableScenes(items, this.config, {
          maxProbes: 16,
          limit: 25,
        });
        const ordered = page === 1 ? this.rotateShuffle(verified, 30_000, tag.length + 7) : verified;
        return ordered.map(mediaItemToMetaPreview);
      }
      return items.map(mediaItemToMetaPreview);
    }
    if (favOnly) return [];
    return this.listScenes({ page, q: tag });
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
    const cacheKey = `v6:fav:scenes:${filter}:${favoritesMode}:${sort}:${tagFilter ?? ''}:${opts.page ?? 1}`;

    return withEdgeCache(cacheKey, 300, async () => {
      if (this.stash.isConfigured) {
        try {
          const tagId = tagFilter ? await this.resolveStashTagId(tagFilter) : null;
          const items = await this.stash.listScenes({
            page: opts.page,
            perPage: 60,
            favorites: favoritesMode,
            tagId: tagId || undefined,
            q: tagFilter && !tagId ? tagFilter : undefined,
            sort,
          });
          const today = new Date().toISOString().slice(0, 10);
          const allowed = capPerformerRepetition(
            items.filter(
              (item) =>
                (!item.date || item.date <= today) &&
                isAllowedMediaItem(item, filter, HOME_FILTER_OPTS)
            ),
            2
          ).slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall back below
        }
      }
      if (tagFilter) {
        return this.listScenesByTag({ tag: tagFilter, page: opts.page });
      }
      if ((opts.page ?? 1) === 1) {
        return this.listScenes({ page: 1 });
      }
      return [];
    });
  }

  async listFavoritePerformers(opts: { page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const femaleOnly = filter === 'straight';
    const page = opts.page ?? 1;
    const poolCacheKey = `v7:fav:performers:pool:dual:${filter}`;

    // 60s edge cache so newly liked performers on StashDB or ThePornDB appear live
    const pool = await withEdgeCache<MetaPreview[]>(poolCacheKey, 60, async () => {
      const [stashPerformers, tpdbPerformers] = await Promise.all([
        (async () => {
          if (!this.stash.isConfigured) return [];
          try {
            const firstPage = await this.stash.listPerformers({
              page: 1,
              perPage: 100,
              femaleOnly,
              isFavorite: true,
            });
            let all = firstPage;
            if (firstPage.length >= 100) {
              const secondPage = await this.stash
                .listPerformers({
                  page: 2,
                  perPage: 100,
                  femaleOnly,
                  isFavorite: true,
                })
                .catch(() => []);
              const seen = new Set(all.map((p) => p.id));
              for (const p of secondPage) {
                if (!seen.has(p.id)) {
                  seen.add(p.id);
                  all.push(p);
                }
              }
            }
            return all;
          } catch {
            return [];
          }
        })(),
        (async () => {
          if (!this.tpdb.isConfigured) return [];
          try {
            const favs = await this.tpdb.getFavourites();
            const fetched = await Promise.all(
              favs.performers.slice(0, 40).map((id) => this.tpdb.getPerformer(id).catch(() => null))
            );
            return fetched.filter((p): p is NormalizedPerformer => Boolean(p));
          } catch {
            return [];
          }
        })(),
      ]);

      // Deduplicate by normalized performer name (preferring StashDB entry if present in both)
      const seenNames = new Set<string>();
      const merged: NormalizedPerformer[] = [];
      for (const p of [...stashPerformers, ...tpdbPerformers]) {
        if (!isAllowedPerformer(p, filter)) continue;
        const nameKey = p.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!nameKey || seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);
        merged.push(p);
      }

      return merged.map(performerToMetaPreview);
    });

    if (pool.length === 0) return [];

    // Rotate shuffle order every 30 seconds so every visit/refresh shows a fresh mix
    // across ALL favorite performers while keeping page 1/2/3 pagination duplicate-free.
    const shuffled = [...pool];
    let seed = Math.floor(Date.now() / 30_000) || 1;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    const start = (page - 1) * 25;
    return shuffled.slice(start, start + 25);
  }

  async listFavoriteStudios(opts: { page?: number }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const page = opts.page ?? 1;
    const cacheKey = `v5:fav:studios:dual:az:${filter}`;

    // 60s edge cache so newly liked studios on StashDB or ThePornDB appear live
    const allStudios = await withEdgeCache<MetaPreview[]>(cacheKey, 60, async () => {
      const [stashStudios, tpdbStudios] = await Promise.all([
        this.stash.isConfigured
          ? this.stash
              .listStudios({ page: 1, perPage: 100, isFavorite: true })
              .catch(() => [])
          : Promise.resolve([]),
        (async () => {
          if (!this.tpdb.isConfigured) return [];
          try {
            const favs = await this.tpdb.getFavourites();
            const fetched = await Promise.all(
              favs.sites.slice(0, 30).map((id) => this.tpdb.getSite(id).catch(() => null))
            );
            return fetched.filter((s): s is NormalizedSite => Boolean(s));
          } catch {
            return [];
          }
        })(),
      ]);

      const seenNames = new Set<string>();
      const merged: NormalizedSite[] = [];
      for (const s of [...stashStudios, ...tpdbStudios]) {
        if (!isAllowedStudio(s, filter)) continue;
        const nameKey = s.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!nameKey || seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);
        merged.push(s);
      }

      return merged
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(siteToMetaPreview);
    });

    const start = (page - 1) * 25;
    return allStudios.slice(start, start + 25);
  }

  async listScenes(opts: { page?: number; q?: string; genre?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const sort = this.resolveStashSort(opts.genre);
    const isSortGenre = ['trending', 'popular', 'latest'].includes(opts.genre?.toLowerCase() || '');
    const studioOrNiche = isSortGenre ? undefined : opts.genre;
    const cacheKey = `v5:catalog:scenes:dual:${filter}:${sort}:${opts.page ?? 1}:${opts.q ?? ''}:${studioOrNiche ?? ''}`;

    return withEdgeCache(cacheKey, 600, async () => {
      const query = [studioOrNiche, opts.q].filter(Boolean).join(' ').trim() || undefined;
      const today = new Date().toISOString().slice(0, 10);

      const [tpdbItems, stashItems] = await Promise.all([
        this.tpdb.isConfigured
          ? this.tpdb.listScenes({ page: opts.page, perPage: 25, q: query }).catch(() => [])
          : Promise.resolve([]),
        this.useStashFallback
          ? this.stash
              .listScenes({ page: opts.page, perPage: 40, q: query, sort })
              .catch(() => [])
          : Promise.resolve([]),
      ]);

      // Interleave TPDB + StashDB and deduplicate across both databases
      const combined = dedupeMediaItems([...tpdbItems, ...stashItems]).filter(
        (item) =>
          (!item.date || item.date <= today) &&
          isAllowedMediaItem(item, filter, HOME_FILTER_OPTS)
      );

      const ordered =
        query || sort === 'DATE'
          ? capPerformerRepetition(combined, 2).slice(0, 25)
          : this.filterAndBoostHomeScenes(combined, filter);

      return ordered.map(mediaItemToMetaPreview);
    });
  }

  async listMovies(opts: { page?: number; q?: string; siteId?: string; genre?: string }): Promise<MetaPreview[]> {
    const filter = this.config.contentFilter;
    const STUDIO_GENRE_MAP: Record<string, { siteId: string; inherentlyMature: boolean }> = {
      'studio: score': { siteId: '6485', inherentlyMature: false },
      'studio: lacey starr': { siteId: '8188', inherentlyMature: true },
      'studio: older women': { siteId: '4532', inherentlyMature: true },
      'studio: mature xxx': { siteId: '7746', inherentlyMature: true },
      'studio: porn mega load': { siteId: '2202', inherentlyMature: false },
      'studio: mature nl': { siteId: '6100', inherentlyMature: true },
    };

    const genreKey = (opts.genre || '').trim().toLowerCase();
    const studioMatch = genreKey ? STUDIO_GENRE_MAP[genreKey] : undefined;
    const effectiveSiteId = studioMatch
      ? studioMatch.siteId
      : opts.q || opts.genre
        ? opts.siteId
        : opts.siteId ?? '6485';

    const matureSignal =
      /\b(mature|milf|milfs|cougar|cougars|older\s*wom[ae]n|mom|moms|mommy|mother|housewife|housewives|granny|gilf|grandma|30\+|40\+|50\+|60\+|aunt|stepmom|wife|wives)\b/i;
    const youthBlock =
      /\b(teen|teens|18\+|19\+|barely\s*legal|college|coed|schoolgirl|sorority|young\s*(girl|girls|babe|babes)|virgin|babysitter|stepdaughter|lil\s*sis|cheerleader)\b/i;

    // For tag genres in Discover -> Movies, pair non-age tags with "mature" so results stay mature
    const effectiveQuery = opts.q
      ? opts.q
      : studioMatch
        ? undefined
        : opts.genre
          ? matureSignal.test(opts.genre)
            ? opts.genre
            : `mature ${opts.genre}`
          : undefined;

    const cacheKey = `v9:catalog:movies:tpdb:${filter}:${effectiveSiteId ?? 'all'}:${opts.page ?? 1}:${effectiveQuery ?? ''}:${genreKey}`;
    return withEdgeCache(cacheKey, 900, async () => {
      if (this.tpdb.isConfigured) {
        try {
          const items = await this.tpdb.listMovies({
            page: opts.page,
            perPage: 25,
            q: effectiveQuery,
            siteId: effectiveSiteId,
          });
          const seenTitles = new Set<string>();
          const allowed = items
            .filter((item) => {
              if (!item.poster || !/^https?:\/\//i.test(item.poster)) return false;
              if (!isAllowedMediaItem(item, filter, { minYear: 2008 })) return false;
              const text = [item.title, item.description || '', item.site?.name || '', ...(item.tags || [])].join(' ');
              if (youthBlock.test(text)) return false;
              if (!opts.q && !studioMatch?.inherentlyMature && !matureSignal.test(text)) return false;
              const titleKey = normalizeMovieTitleKey(item.title);
              if (titleKey && seenTitles.has(titleKey)) return false;
              if (titleKey) seenTitles.add(titleKey);
              return true;
            })
            .slice(0, 25);
          if (allowed.length > 0) return allowed.map(mediaItemToMetaPreview);
        } catch {
          // Fall through
        }
      }

      if (opts.q) {
        const nzbMovies = await listIndexerMovies(this.config, { page: opts.page, q: opts.q });
        const allowedNzb = nzbMovies
          .filter((item) => Boolean(item.poster) && isAllowedMediaItem(item, filter, { minYear: 2008 }))
          .slice(0, 25);
        if (allowedNzb.length > 0) return allowedNzb.map(mediaItemToMetaPreview);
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
    const cacheKey = `v3:catalog:studios:${filter}:${opts.page ?? 1}:${opts.q ?? ''}`;
    return withEdgeCache(cacheKey, 1800, async () => {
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

    return withEdgeCache(`v6:meta:${filter}:${addonId}`, 1800, async () => {
      if (parsed.kind === 'scene' || parsed.kind === 'movie' || parsed.kind === 'jav') {
        const item = await this.getMediaItem(addonId);
        return item ? mediaItemToMetaDetail(item) : null;
      }

      if (parsed.kind === 'performer') {
        if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
          const [performer, scenes] = await Promise.all([
            this.tpdb.getPerformer(parsed.rawId),
            this.tpdb.listScenes({ performerId: parsed.rawId, perPage: 25 }).catch(() => []),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter, DETAIL_FILTER_OPTS));
          return performer ? performerToMetaDetail(performer, filtered) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [performer, scenes] = await Promise.all([
            this.stash.getPerformer(parsed.rawId),
            this.stash.listScenes({ performerId: parsed.rawId, perPage: 60, sort: 'DATE' }).catch(() => []),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter, DETAIL_FILTER_OPTS));
          return performer ? performerToMetaDetail(performer, filtered) : null;
        }
      }

      if (parsed.kind === 'site') {
        if (parsed.source === 'tpdb' && this.tpdb.isConfigured) {
          const [site, scenes, movies] = await Promise.all([
            this.tpdb.getSite(parsed.rawId),
            this.tpdb.listScenes({ siteId: parsed.rawId, perPage: 25 }).catch(() => []),
            this.tpdb.listMovies({ siteId: parsed.rawId, perPage: 25 }).catch(() => []),
          ]);
          const combined = dedupeMediaItems([...scenes, ...movies]);
          const filtered = combined.filter((s) => isAllowedMediaItem(s, filter, DETAIL_FILTER_OPTS));
          return site ? siteToMetaDetail(site, filtered) : null;
        }
        if (parsed.source === 'stash' && this.stash.isConfigured) {
          const [site, scenes] = await Promise.all([
            this.stash.getStudio(parsed.rawId),
            this.stash.listScenes({ studioId: parsed.rawId, perPage: 60, sort: 'DATE' }).catch(() => []),
          ]);
          const filtered = scenes.filter((s) => isAllowedMediaItem(s, filter, DETAIL_FILTER_OPTS));
          return site ? siteToMetaDetail(site, filtered) : null;
        }
      }

      return null;
    });
  }
}

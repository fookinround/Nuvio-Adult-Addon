import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaPreview } from '../types/stremio';
import {
  getRecentWatchedIds30d,
  HUB_PAGE_SIZE,
  loadVerifiedLibrary,
  selectDynamicNicheSpotlight,
  selectEndlessShuffleFromLibrary,
  selectHiddenGemsFromLibrary,
  selectLatestReleasesFromLibrary,
  selectLongScenesFromLibrary,
  selectNicheIndieFromLibrary,
  selectPerformerSpotlightFromLibrary,
  selectPopularFromLibrary,
  selectRandomVerifiedForYou,
  selectRecommendedFromLibrary,
  selectTagFromLibrary,
  selectThrowbacksFromLibrary,
} from '../utils/library';
import {
  loadVerifiedMovies,
  selectLatestStudioMovies,
  selectMoviesByGenre,
  selectTagMatchedMovies,
  selectThrowbackMovies,
  selectVerifiedMovies,
} from '../utils/moviesLibrary';
import { loadTasteProfile } from '../utils/profile';

export interface ParsedExtra {
  search?: string;
  genre?: string;
  skip: number;
}

export function parseExtraSegment(extraRaw?: string): ParsedExtra {
  if (!extraRaw) return { skip: 0 };
  const cleaned = extraRaw.replace(/\.json$/i, '');
  const params = new URLSearchParams(cleaned);
  const skip = Math.max(0, Number.parseInt(params.get('skip') || '0', 10) || 0);
  return {
    search: params.get('search')?.trim() || undefined,
    genre: params.get('genre')?.trim() || undefined,
    skip,
  };
}

/** Ensures Scene previews (including older cached KV records) carry type='series' and landscape framing. */
function asSeriesScenePreviews(metas: MetaPreview[]): MetaPreview[] {
  return metas.map((m) => ({
    ...m,
    type: 'series',
    posterShape: 'landscape',
  }));
}

export async function handleCatalog(
  config: ResolvedConfig,
  type: string,
  catalogId: string,
  extraRaw?: string,
  kv?: KVNamespace
): Promise<{ metas: MetaPreview[] }> {
  const metadata = new MetadataService(config);
  const extra = parseExtraSegment(extraRaw);
  const page = Math.floor(extra.skip / HUB_PAGE_SIZE) + 1;

  // Accept both 'series' (v2.2.0+) and legacy 'movie' for Scene catalogs during manifest refresh
  const isSceneType = type === 'series' || type === 'movie';

  if (isSceneType && catalogId === 'stash-latest-scenes') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectLatestReleasesFromLibrary(library, page, HUB_PAGE_SIZE)),
      };
    }
    const metas = await metadata.listFavoriteScenes({ page });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-fav-scenes') {
    const metas = await metadata.listFavoriteScenes({ page, genre: extra.genre });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-recommended') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length >= 20) {
      const exclude = getRecentWatchedIds30d(profile);
      const metas = selectRecommendedFromLibrary(library, profile, exclude, page, HUB_PAGE_SIZE);
      if (metas.length > 0) return { metas: asSeriesScenePreviews(metas) };
    }
    const metas = await metadata.listRecommendedScenes({ profile, page });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-endless-shuffle') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectEndlessShuffleFromLibrary(library, profile, page, HUB_PAGE_SIZE)),
      };
    }
    const metas = await metadata.listFavoritePopularScenes({ page });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-random-for-you') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectRandomVerifiedForYou(library, profile, page, HUB_PAGE_SIZE)),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-niche-indie') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectNicheIndieFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-performer-spotlight') {
    const [library, favPerformers] = await Promise.all([
      loadVerifiedLibrary(kv),
      metadata.listFavoritePerformers({ page: 1 }).catch(() => []),
    ]);
    if (library.scenes.length > 0) {
      const favIds = new Set(
        favPerformers.map((p) => p.id.split(':').slice(2).join(':')).filter(Boolean)
      );
      return {
        metas: asSeriesScenePreviews(
          selectPerformerSpotlightFromLibrary(library, page, HUB_PAGE_SIZE, favIds)
        ),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-hidden-gems') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectHiddenGemsFromLibrary(library, profile, page, HUB_PAGE_SIZE)),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-recent-watched') {
    const profile = await loadTasteProfile(kv);
    const start = extra.skip;
    // Mixes both watched Scenes (series/landscape) and Full Movies (movie/poster)
    const metas = profile.recentWatched.slice(start, start + HUB_PAGE_SIZE).map((item) => {
      const isMovie = item.id.includes(':movie:');
      return {
        ...item,
        type: isMovie ? ('movie' as const) : ('series' as const),
        posterShape: isMovie ? ('poster' as const) : ('landscape' as const),
      };
    });
    return { metas };
  }

  if (type === 'series' && catalogId === 'stash-fav-performers') {
    const metas = await metadata.listFavoritePerformers({ page });
    return { metas };
  }

  if (type === 'series' && catalogId === 'stash-fav-studios') {
    const metas = await metadata.listFavoriteStudios({ page });
    return { metas };
  }

  if (isSceneType && catalogId === 'stash-popular-scenes') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length >= 20) {
      return { metas: asSeriesScenePreviews(selectPopularFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    const metas = await metadata.listFavoritePopularScenes({ page });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-niche-spotlight') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectDynamicNicheSpotlight(library, page, HUB_PAGE_SIZE)) };
    }
    const metas = await metadata.listScenesByTag({ tag: 'Creampie', page, favoritesOnly: true });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-throwbacks') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectThrowbacksFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-long-scenes') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectLongScenesFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (
    isSceneType &&
    ['stash-row-milf', 'stash-row-busty', 'stash-row-anal', 'stash-row-lesbian'].includes(catalogId)
  ) {
    const defaultTag =
      catalogId === 'stash-row-milf'
        ? 'Mature'
        : catalogId === 'stash-row-busty'
          ? 'Big Tits'
          : catalogId === 'stash-row-anal'
            ? 'Anal'
            : 'Threesome';
    const tag = extra.genre || defaultTag;
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length >= 20) {
      const fromKv = selectTagFromLibrary(library, tag, page, HUB_PAGE_SIZE);
      if (fromKv.length >= 10 || page > 1) {
        return { metas: asSeriesScenePreviews(fromKv) };
      }
    }
    const metas = await metadata.listScenesByTag({ tag, page, favoritesOnly: true });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'tpdb-scenes') {
    const metas = await metadata.listScenes({ page, q: extra.search, genre: extra.genre });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (isSceneType && catalogId === 'stash-tags') {
    const metas = await metadata.listScenesByTag({ tag: extra.search || extra.genre, page });
    return { metas: asSeriesScenePreviews(metas) };
  }

  // ---- Full Movies Hub (portrait 2:3 DVD covers under Discover -> Movies) ----
  if (type === 'movie' && catalogId === 'tpdb-movies') {
    if (!extra.search) {
      const moviesLib = await loadVerifiedMovies(kv);
      if (moviesLib.movies.length > 0) {
        return { metas: selectVerifiedMovies(moviesLib, page, HUB_PAGE_SIZE) };
      }
    }
    const metas = await metadata.listMovies({ page, q: extra.search });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-latest') {
    if (!extra.search) {
      const moviesLib = await loadVerifiedMovies(kv);
      if (moviesLib.movies.length > 0) {
        return { metas: selectLatestStudioMovies(moviesLib, page, HUB_PAGE_SIZE) };
      }
    }
    const metas = await metadata.listMovies({ page, q: extra.search });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-tags') {
    const [moviesLib, profile] = await Promise.all([loadVerifiedMovies(kv), loadTasteProfile(kv)]);
    if (moviesLib.movies.length > 0) {
      return { metas: selectTagMatchedMovies(moviesLib, profile, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listMovies({ page, genre: 'Mature' });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-throwbacks') {
    const moviesLib = await loadVerifiedMovies(kv);
    const classics = selectThrowbackMovies(moviesLib, page, HUB_PAGE_SIZE);
    return { metas: classics };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-discover') {
    if (!extra.search && extra.genre) {
      const moviesLib = await loadVerifiedMovies(kv);
      const fromKv = selectMoviesByGenre(moviesLib, extra.genre, page, HUB_PAGE_SIZE);
      if (fromKv.length >= 6 || page > 1) {
        return { metas: fromKv };
      }
    }
    const metas = await metadata.listMovies({ page, q: extra.search, genre: extra.genre });
    return { metas };
  }

  if (isSceneType && catalogId === 'tpdb-jav') {
    const metas = await metadata.listJav({ page, q: extra.search });
    return { metas: asSeriesScenePreviews(metas) };
  }

  if (type === 'series' && catalogId === 'tpdb-performers') {
    const metas = await metadata.listPerformers({ page, q: extra.search });
    return { metas };
  }

  if (type === 'series' && catalogId === 'tpdb-studios') {
    const metas = await metadata.listStudios({ page, q: extra.search });
    return { metas };
  }

  return { metas: [] };
}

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
  selectLongScenesFromLibrary,
  selectNicheIndieFromLibrary,
  selectPerformerSpotlightFromLibrary,
  selectPopularFromLibrary,
  selectRecommendedFromLibrary,
  selectTagFromLibrary,
  selectThrowbacksFromLibrary,
} from '../utils/library';
import { loadVerifiedMovies, selectVerifiedMovies } from '../utils/moviesLibrary';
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

  if (type === 'movie' && catalogId === 'stash-fav-scenes') {
    const metas = await metadata.listFavoriteScenes({ page, genre: extra.genre });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-recommended') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length >= 20) {
      const exclude = getRecentWatchedIds30d(profile);
      const metas = selectRecommendedFromLibrary(library, profile, exclude, page, HUB_PAGE_SIZE);
      if (metas.length > 0) return { metas };
    }
    const metas = await metadata.listRecommendedScenes({ profile, page });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-endless-shuffle') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length > 0) {
      return { metas: selectEndlessShuffleFromLibrary(library, profile, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listFavoritePopularScenes({ page });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-niche-indie') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: selectNicheIndieFromLibrary(library, page, HUB_PAGE_SIZE) };
    }
    return { metas: [] };
  }

  if (type === 'movie' && catalogId === 'stash-performer-spotlight') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: selectPerformerSpotlightFromLibrary(library, page, HUB_PAGE_SIZE) };
    }
    return { metas: [] };
  }

  if (type === 'movie' && catalogId === 'stash-hidden-gems') {
    const [profile, library] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    if (library.scenes.length > 0) {
      return { metas: selectHiddenGemsFromLibrary(library, profile, page, HUB_PAGE_SIZE) };
    }
    return { metas: [] };
  }

  if (type === 'movie' && catalogId === 'stash-recent-watched') {
    const profile = await loadTasteProfile(kv);
    const start = extra.skip;
    const metas = profile.recentWatched.slice(start, start + HUB_PAGE_SIZE);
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

  if (type === 'movie' && catalogId === 'stash-popular-scenes') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length >= 20) {
      return { metas: selectPopularFromLibrary(library, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listFavoritePopularScenes({ page });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-niche-spotlight') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: selectDynamicNicheSpotlight(library, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listScenesByTag({ tag: 'Creampie', page, favoritesOnly: true });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-throwbacks') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: selectThrowbacksFromLibrary(library, page, HUB_PAGE_SIZE) };
    }
    return { metas: [] };
  }

  if (type === 'movie' && catalogId === 'stash-long-scenes') {
    const library = await loadVerifiedLibrary(kv);
    if (library.scenes.length > 0) {
      return { metas: selectLongScenesFromLibrary(library, page, HUB_PAGE_SIZE) };
    }
    return { metas: [] };
  }

  if (
    type === 'movie' &&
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
        return { metas: fromKv };
      }
    }
    const metas = await metadata.listScenesByTag({ tag, page, favoritesOnly: true });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-scenes') {
    const metas = await metadata.listScenes({ page, q: extra.search, genre: extra.genre });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-tags') {
    const metas = await metadata.listScenesByTag({ tag: extra.search || extra.genre, page });
    return { metas };
  }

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

  if (type === 'movie' && catalogId === 'tpdb-jav') {
    const metas = await metadata.listJav({ page, q: extra.search });
    return { metas };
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

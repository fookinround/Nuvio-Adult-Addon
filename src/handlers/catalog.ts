import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaPreview } from '../types/stremio';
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
  const page = Math.floor(extra.skip / 25) + 1;

  if (type === 'movie' && catalogId === 'stash-fav-scenes') {
    const metas = await metadata.listFavoriteScenes({ page, genre: extra.genre });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-recommended') {
    const profile = await loadTasteProfile(kv);
    const metas = await metadata.listRecommendedScenes({ profile, page });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-recent-watched') {
    const profile = await loadTasteProfile(kv);
    const start = extra.skip;
    const metas = profile.recentWatched.slice(start, start + 25);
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
    const metas = await metadata.listFavoritePopularScenes({ page });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-row-milf') {
    const metas = await metadata.listScenesByTag({
      tag: extra.genre || 'Mature',
      page,
      favoritesOnly: true,
    });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-row-busty') {
    const metas = await metadata.listScenesByTag({
      tag: extra.genre || 'Big Tits',
      page,
      favoritesOnly: true,
    });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-row-anal') {
    const metas = await metadata.listScenesByTag({
      tag: extra.genre || 'Anal',
      page,
      favoritesOnly: true,
    });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'stash-row-lesbian') {
    const metas = await metadata.listScenesByTag({
      tag: extra.genre || 'Lesbian',
      page,
      favoritesOnly: true,
    });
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

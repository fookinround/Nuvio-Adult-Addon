import { TorBoxClient } from '../debrid/torbox';
import { formatBytes, parseReleaseInfo } from '../indexers/queryBuilder';
import { MetadataService, normalizeMovieTitleKey, normalizeSceneDedupKey } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaPreview } from '../types/stremio';
import {
  filterLibraryToTorboxOrEasynews,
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
  isTorboxOrEasynewsMovie,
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

function cleanCloudDisplayTitle(raw: string): string {
  const cleaned = raw
    .replace(/\.(mp4|mkv|mov|avi|webm|m4v|wmv)$/i, '')
    .replace(/\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|HEVC|x264|x265|WEB-?DL|DVDRip|BDRip)\b.*/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw;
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

  if (isSceneType && catalogId === 'tb-my-cloud') {
    const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
    if (!torbox.isConfigured) return { metas: [] };
    const [cloudItems, sceneLib, moviesLib] = await Promise.all([
      torbox.getMyCloudItems().catch(() => []),
      loadVerifiedLibrary(kv),
      loadVerifiedMovies(kv),
    ]);
    if (cloudItems.length === 0) return { metas: [] };

    const metas: MetaPreview[] = [];
    const seenMetaIds = new Set<string>();
    for (const item of cloudItems) {
      const displayTitle = cleanCloudDisplayTitle(item.name);
      const sceneKey = normalizeSceneDedupKey(displayTitle);
      const movieKey = normalizeMovieTitleKey(displayTitle);
      const matchedMovie =
        movieKey.length >= 6
          ? moviesLib.movies.find((m) => {
              const mk = normalizeMovieTitleKey(m.preview.name);
              return mk.length >= 6 && (movieKey.includes(mk) || mk.includes(movieKey));
            })
          : undefined;
      const matchedScene =
        !matchedMovie && sceneKey.length >= 6
          ? sceneLib.scenes.find((s) => {
              const sk = normalizeSceneDedupKey(s.preview.name);
              return sk.length >= 6 && (sceneKey.includes(sk) || sk.includes(sceneKey));
            })
          : undefined;

      if (matchedMovie) {
        if (seenMetaIds.has(matchedMovie.preview.id)) continue;
        seenMetaIds.add(matchedMovie.preview.id);
        metas.push({
          ...matchedMovie.preview,
          type: 'movie',
          posterShape: 'poster',
        });
      } else if (matchedScene) {
        if (seenMetaIds.has(matchedScene.preview.id)) continue;
        seenMetaIds.add(matchedScene.preview.id);
        metas.push({
          ...matchedScene.preview,
          type: 'series',
          posterShape: 'landscape',
        });
      } else {
        const tbId = `tb:${item.protocol}:${item.id}`;
        if (seenMetaIds.has(tbId)) continue;
        seenMetaIds.add(tbId);
        const info = parseReleaseInfo(item.name);
        const protoLabel = item.protocol === 'usenet' ? 'Usenet' : 'Torrent';
        metas.push({
          id: tbId,
          type: 'series',
          name: displayTitle.slice(0, 90),
          posterShape: 'landscape',
          description: `☁️ TorBox Cloud (${protoLabel}) · ${info.resolution} · ${formatBytes(item.sizeBytes)}\n${item.name}`,
          genres: ['TorBox Cloud', protoLabel, info.resolution],
        });
      }
    }

    const start = extra.skip;
    return { metas: metas.slice(start, start + HUB_PAGE_SIZE) };
  }

  if (isSceneType && catalogId === 'stash-latest-scenes') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectLatestReleasesFromLibrary(library, page, HUB_PAGE_SIZE)),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-fav-scenes') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length === 0) return { metas: [] };
    if (extra.genre) {
      return {
        metas: asSeriesScenePreviews(selectTagFromLibrary(library, extra.genre, page, HUB_PAGE_SIZE)),
      };
    }
    return {
      metas: asSeriesScenePreviews(selectLatestReleasesFromLibrary(library, page, HUB_PAGE_SIZE)),
    };
  }

  if (isSceneType && catalogId === 'stash-recommended') {
    const [profile, rawLibrary] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
    if (library.scenes.length > 0) {
      const exclude = getRecentWatchedIds30d(profile);
      const metas = selectRecommendedFromLibrary(library, profile, exclude, page, HUB_PAGE_SIZE);
      return { metas: asSeriesScenePreviews(metas) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-endless-shuffle') {
    const [profile, rawLibrary] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectEndlessShuffleFromLibrary(library, profile, page, HUB_PAGE_SIZE)),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-random-for-you') {
    const [profile, rawLibrary] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
    if (library.scenes.length > 0) {
      return {
        metas: asSeriesScenePreviews(selectRandomVerifiedForYou(library, profile, page, HUB_PAGE_SIZE)),
      };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-niche-indie') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectNicheIndieFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-performer-spotlight') {
    const [rawLibrary, favPerformers] = await Promise.all([
      loadVerifiedLibrary(kv),
      metadata.listFavoritePerformers({ page: 1 }).catch(() => []),
    ]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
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
    const [profile, rawLibrary] = await Promise.all([loadTasteProfile(kv), loadVerifiedLibrary(kv)]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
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
    const [metas, rawLibrary, moviesLib] = await Promise.all([
      metadata.listFavoriteStudios({ page }),
      loadVerifiedLibrary(kv),
      loadVerifiedMovies(kv),
    ]);
    const library = filterLibraryToTorboxOrEasynews(rawLibrary);
    const verifiedSiteIds = new Set<string>();
    const verifiedSiteNames = new Set<string>();
    for (const s of library.scenes) {
      if (s.studioId) verifiedSiteIds.add(s.studioId.toLowerCase());
      if (s.studioName) verifiedSiteNames.add(s.studioName.trim().toLowerCase());
    }
    for (const m of moviesLib.movies) {
      if (!isTorboxOrEasynewsMovie(m)) continue;
      if (m.studioName) verifiedSiteNames.add(m.studioName.trim().toLowerCase());
    }
    const filtered = metas.filter((studio) => {
      const rawSiteId = studio.id.split(':').slice(2).join(':').toLowerCase();
      const nameLower = (studio.name || '').trim().toLowerCase();
      return verifiedSiteIds.has(rawSiteId) || verifiedSiteNames.has(nameLower);
    });
    return { metas: filtered.length > 0 ? filtered : metas };
  }

  if (isSceneType && catalogId === 'stash-popular-scenes') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectPopularFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-niche-spotlight') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectDynamicNicheSpotlight(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-throwbacks') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectThrowbacksFromLibrary(library, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
  }

  if (isSceneType && catalogId === 'stash-long-scenes') {
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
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
    const library = filterLibraryToTorboxOrEasynews(await loadVerifiedLibrary(kv));
    if (library.scenes.length > 0) {
      return { metas: asSeriesScenePreviews(selectTagFromLibrary(library, tag, page, HUB_PAGE_SIZE)) };
    }
    return { metas: [] };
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
      return { metas: selectVerifiedMovies(moviesLib, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listMovies({ page, q: extra.search });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-latest') {
    if (!extra.search) {
      const moviesLib = await loadVerifiedMovies(kv);
      return { metas: selectLatestStudioMovies(moviesLib, page, HUB_PAGE_SIZE) };
    }
    const metas = await metadata.listMovies({ page, q: extra.search });
    return { metas };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-tags') {
    const [moviesLib, profile] = await Promise.all([loadVerifiedMovies(kv), loadTasteProfile(kv)]);
    return { metas: selectTagMatchedMovies(moviesLib, profile, page, HUB_PAGE_SIZE) };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-throwbacks') {
    const moviesLib = await loadVerifiedMovies(kv);
    const classics = selectThrowbackMovies(moviesLib, page, HUB_PAGE_SIZE);
    return { metas: classics };
  }

  if (type === 'movie' && catalogId === 'tpdb-movies-discover') {
    if (!extra.search && extra.genre) {
      const moviesLib = await loadVerifiedMovies(kv);
      return { metas: selectMoviesByGenre(moviesLib, extra.genre, page, HUB_PAGE_SIZE) };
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

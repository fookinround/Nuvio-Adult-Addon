import { TorBoxClient } from '../debrid/torbox';
import { formatBytes, parseReleaseInfo } from '../indexers/queryBuilder';
import { MetadataService, normalizeMovieTitleKey } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaDetail } from '../types/stremio';
import {
  cleanCloudDisplayTitle,
  loadCloudMetaCache,
  matchCloudItemLocally,
  resolveCloudItemRemote,
  saveCloudMetaCache,
} from '../utils/cloudMeta';
import { isTorboxOrEasynewsScene, loadVerifiedLibrary } from '../utils/library';
import { isTorboxOrEasynewsMovie, loadVerifiedMovies } from '../utils/moviesLibrary';
import { loadPlayableIndex } from '../utils/playableIndex';

function normalizeTitleLookup(title?: string): string {
  return normalizeMovieTitleKey(title || '');
}

export async function handleMeta(
  config: ResolvedConfig,
  rawId: string,
  kv?: KVNamespace
): Promise<{ meta: MetaDetail | null }> {
  const id = decodeURIComponent(rawId).replace(/\.json$/i, '');

  const tbMatch = id.match(/^tb:(usenet|torrent):(\d+)$/i);
  if (tbMatch) {
    const proto = tbMatch[1].toLowerCase() as 'usenet' | 'torrent';
    const torboxId = Number.parseInt(tbMatch[2], 10);
    const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
    if (!torbox.isConfigured || !Number.isFinite(torboxId)) return { meta: null };
    const [cloudItems, sceneLib, moviesLib, playableIdx, metaCache] = await Promise.all([
      torbox.getMyCloudItems().catch(() => []),
      loadVerifiedLibrary(kv),
      loadVerifiedMovies(kv),
      loadPlayableIndex(kv),
      loadCloudMetaCache(kv),
    ]);
    const found = cloudItems.find((item) => item.protocol === proto && item.id === torboxId);
    if (!found) return { meta: null };
    const info = parseReleaseInfo(found.name);
    const protoLabel = proto === 'usenet' ? 'Usenet' : 'Torrent';
    const tbKey = `tb:${proto}:${found.id}`;
    const displayName = cleanCloudDisplayTitle(found.name);

    let enriched = matchCloudItemLocally(found, sceneLib, moviesLib, playableIdx.entries);
    if (!enriched) {
      const cached = metaCache.entries[tbKey];
      if (cached?.preview) {
        enriched = {
          type: cached.preview.type === 'movie' ? 'movie' : 'scene',
          preview: cached.preview,
          cast: cached.cast,
          director: cached.director,
          releaseDate: cached.releaseDate,
        };
      } else {
        const remote = await resolveCloudItemRemote(config, found);
        await saveCloudMetaCache(kv, { [tbKey]: remote });
        if (remote.preview) {
          enriched = {
            type: remote.preview.type === 'movie' ? 'movie' : 'scene',
            preview: remote.preview,
            cast: remote.cast,
            director: remote.director,
            releaseDate: remote.releaseDate,
          };
        }
      }
    }

    if (enriched) {
      const p = enriched.preview;
      const released = enriched.releaseDate ? `${enriched.releaseDate}T00:00:00.000Z` : undefined;
      return {
        meta: {
          ...p,
          id: tbKey,
          type: 'series',
          posterShape: p.posterShape || 'landscape',
          released,
          cast: enriched.cast?.length ? enriched.cast : undefined,
          director: enriched.director?.length ? enriched.director : undefined,
          description: `${p.description || ''}\n\n☁️ TorBox Cloud (${protoLabel}) · ${info.resolution} · ${formatBytes(found.sizeBytes)}`.trim(),
          videos: [
            {
              id: tbKey,
              title: `Play from TorBox Cloud — ${p.name}`,
              season: 1,
              episode: 1,
              released: released || found.updatedAt || undefined,
              thumbnail: p.poster || p.background,
            },
          ],
        },
      };
    }

    return {
      meta: {
        id: tbKey,
        type: 'series',
        name: displayName,
        posterShape: 'landscape',
        description: `☁️ TorBox Cloud (${protoLabel})\nResolution: ${info.resolution}\nSize: ${formatBytes(found.sizeBytes)}\nFilename: ${displayName}`,
        genres: ['TorBox Cloud', protoLabel, info.resolution],
        releaseInfo: found.updatedAt ? found.updatedAt.slice(0, 10) : undefined,
        videos: [
          {
            id: tbKey,
            title: `Play from TorBox Cloud — ${displayName}`,
            season: 1,
            episode: 1,
            released: found.updatedAt || undefined,
          },
        ],
      },
    };
  }

  const isPerformer = id.includes(':performer:');
  const isSite = id.includes(':site:');

  // KV-first fast path (< 30ms) for scenes & movies already verified in our library
  if (kv && !isPerformer && !isSite) {
    if (id.includes(':scene:')) {
      const sceneLib = await loadVerifiedLibrary(kv);
      const foundScene = sceneLib.scenes.find((s) => s.id === id);
      if (foundScene) {
        const p = foundScene.preview;
        const releaseDate = foundScene.date ? `${foundScene.date}T00:00:00.000Z` : undefined;
        return {
          meta: {
            ...p,
            type: 'series',
            posterShape: 'landscape',
            released: releaseDate,
            cast: foundScene.performerNames?.length ? foundScene.performerNames : undefined,
            director: foundScene.studioName ? [foundScene.studioName] : undefined,
            videos: [
              {
                id: foundScene.id,
                title: `Play Scene — ${p.name}`,
                season: 1,
                episode: 1,
                released: releaseDate,
                thumbnail: p.poster || p.background,
                overview: p.description,
              },
            ],
          },
        };
      }
    } else if (id.includes(':movie:')) {
      const moviesLib = await loadVerifiedMovies(kv);
      const foundMovie = moviesLib.movies.find((m) => m.id === id);
      if (foundMovie) {
        const p = foundMovie.preview;
        const releaseDate = foundMovie.date ? `${foundMovie.date}T00:00:00.000Z` : undefined;
        return {
          meta: {
            ...p,
            type: 'movie',
            posterShape: 'poster',
            released: releaseDate,
            director: foundMovie.studioName ? [foundMovie.studioName] : undefined,
          },
        };
      }
    }
  }

  const metadata = new MetadataService(config);
  const meta = await metadata.getMetaDetail(id);

  if (meta && kv && (isPerformer || isSite)) {
    const [sceneLib, moviesLib] = await Promise.all([
      loadVerifiedLibrary(kv),
      loadVerifiedMovies(kv),
    ]);
    const rawEntityId = id.split(':').slice(2).join(':').toLowerCase();
    const entityNameLower = (meta.name || '').trim().toLowerCase();

    const verifiedIds = new Set<string>();
    const verifiedTitles = new Set<string>();
    const seenVideoIds = new Set<string>();
    const seenVideoTitles = new Set<string>();
    const collected: NonNullable<MetaDetail['videos']> = [];

    const addVideo = (v: NonNullable<MetaDetail['videos']>[number]) => {
      if (seenVideoIds.has(v.id)) return;
      const tKey = normalizeTitleLookup(v.title);
      if (tKey.length >= 4 && seenVideoTitles.has(tKey)) return;
      seenVideoIds.add(v.id);
      if (tKey.length >= 4) seenVideoTitles.add(tKey);
      collected.push(v);
    };

    for (const s of sceneLib.scenes) {
      if (!isTorboxOrEasynewsScene(s)) continue;
      verifiedIds.add(s.id);
      const tKey = normalizeTitleLookup(s.preview.name);
      if (tKey.length >= 4) verifiedTitles.add(tKey);

      const matches = isSite
        ? (rawEntityId && (s.studioId || '').toLowerCase() === rawEntityId) ||
          (entityNameLower.length >= 3 && (s.studioName || '').trim().toLowerCase() === entityNameLower)
        : (rawEntityId && (s.performerIds || []).some((pid) => pid.toLowerCase() === rawEntityId)) ||
          (entityNameLower.length >= 3 &&
            (s.performerNames || []).some((pn) => pn.trim().toLowerCase() === entityNameLower));

      if (matches) {
        addVideo({
          id: s.id,
          title: s.preview.name,
          released: s.date ? `${s.date}T00:00:00.000Z` : undefined,
          thumbnail: s.preview.poster || s.preview.background,
          overview: s.preview.description,
          season: 1,
          episode: 1,
        });
      }
    }

    for (const m of moviesLib.movies) {
      if (!isTorboxOrEasynewsMovie(m)) continue;
      verifiedIds.add(m.id);
      const tKey = normalizeTitleLookup(m.preview.name);
      if (tKey.length >= 4) verifiedTitles.add(tKey);

      const matches =
        isSite &&
        entityNameLower.length >= 3 &&
        ((m.studioName || '').trim().toLowerCase() === entityNameLower ||
          (m.studioName || '').trim().toLowerCase().includes(entityNameLower));

      if (matches) {
        addVideo({
          id: m.id,
          title: `${m.preview.name} (Movie)`,
          released: m.date ? `${m.date}T00:00:00.000Z` : undefined,
          thumbnail: m.preview.poster,
          overview: m.preview.description,
          season: 1,
          episode: 1,
        });
      }
    }

    // Also include any upstream meta.videos that match verified KV IDs or titles
    if (Array.isArray(meta.videos)) {
      for (const v of meta.videos) {
        const key = normalizeTitleLookup(v.title);
        if (verifiedIds.has(v.id) || (key.length >= 4 && verifiedTitles.has(key))) {
          addVideo(v);
        }
      }
    }

    collected.sort((a, b) => (b.released || '').localeCompare(a.released || ''));
    meta.videos = collected.map((v, idx) => ({
      ...v,
      season: 1,
      episode: idx + 1,
    }));
  }

  return { meta };
}

import { MetadataService, normalizeMovieTitleKey } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaDetail } from '../types/stremio';
import { isTorboxOrEasynewsScene, loadVerifiedLibrary } from '../utils/library';
import { isTorboxOrEasynewsMovie, loadVerifiedMovies } from '../utils/moviesLibrary';

function normalizeTitleLookup(title?: string): string {
  return normalizeMovieTitleKey(title || '');
}

export async function handleMeta(
  config: ResolvedConfig,
  rawId: string,
  kv?: KVNamespace
): Promise<{ meta: MetaDetail | null }> {
  const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
  const metadata = new MetadataService(config);
  const meta = await metadata.getMetaDetail(id);

  if (meta && kv && (id.includes(':performer:') || id.includes(':site:')) && Array.isArray(meta.videos)) {
    const [sceneLib, moviesLib] = await Promise.all([
      loadVerifiedLibrary(kv),
      loadVerifiedMovies(kv),
    ]);
    const verifiedIds = new Set<string>();
    const verifiedTitles = new Set<string>();

    for (const s of sceneLib.scenes) {
      if (!isTorboxOrEasynewsScene(s)) continue;
      verifiedIds.add(s.id);
      const key = normalizeTitleLookup(s.preview.name);
      if (key.length >= 4) verifiedTitles.add(key);
    }
    for (const m of moviesLib.movies) {
      if (!isTorboxOrEasynewsMovie(m)) continue;
      verifiedIds.add(m.id);
      const key = normalizeTitleLookup(m.preview.name);
      if (key.length >= 4) verifiedTitles.add(key);
    }

    meta.videos = meta.videos.filter((v) => {
      if (verifiedIds.has(v.id)) return true;
      const key = normalizeTitleLookup(v.title);
      return key.length >= 4 && verifiedTitles.has(key);
    });
  }

  return { meta };
}

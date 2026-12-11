import { MetadataService } from '../providers/metadata';
import type { ResolvedConfig } from '../types/config';
import type { MetaDetail } from '../types/stremio';

export async function handleMeta(
  config: ResolvedConfig,
  rawId: string
): Promise<{ meta: MetaDetail | null }> {
  const id = decodeURIComponent(rawId).replace(/\.json$/i, '');
  const metadata = new MetadataService(config);
  const meta = await metadata.getMetaDetail(id);
  return { meta };
}

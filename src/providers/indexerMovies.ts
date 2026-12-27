import { fetchLatestNewznabFeed, getConfiguredNewznabIndexers } from '../indexers/newznab';
import { parseReleaseInfo } from '../indexers/queryBuilder';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(padLen));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function cleanReleaseTitle(raw: string): { title: string; date?: string } {
  let date: string | undefined;
  const ymd = raw.match(/(?:^|[.\-\s_])(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2})(?:$|[.\-\s_])/);
  if (ymd) {
    let y = Number.parseInt(ymd[1], 10);
    if (y < 100) y += 2000;
    if (y >= 1995 && y <= 2035) {
      date = `${y}-${ymd[2]}-${ymd[3]}`;
    }
  }

  let title = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(XXX|1080p|2160p|720p|480p|4K|UHD|MP4|MKV|HEVC|x264|x265|WEB-?DL|DVDRip|XviD|BDRip|FullHD)\b.*/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (title.length < 3) {
    title = raw.replace(/[._]+/g, ' ').trim();
  }
  return { title: title.slice(0, 100), date };
}

export function decodeNzbMovieId(rawId: string): NormalizedMediaItem | null {
  try {
    const parsed = JSON.parse(fromBase64Url(rawId)) as { t?: string; d?: string };
    if (!parsed.t) return null;
    return {
      id: rawId,
      source: 'nzb',
      kind: 'movie',
      title: parsed.t,
      date: parsed.d,
      description: 'Direct Usenet / Torrent release from your configured Newznab feeds.',
      performers: [],
      tags: ['Adult Movie', 'Usenet'],
    };
  } catch {
    return null;
  }
}

export async function listIndexerMovies(
  config: ResolvedConfig,
  opts: { page?: number; q?: string } = {}
): Promise<NormalizedMediaItem[]> {
  const indexers = getConfiguredNewznabIndexers(config);
  if (indexers.length === 0) return [];
  const page = opts.page ?? 1;
  const offset = (page - 1) * 25;

  const batches = await Promise.all(
    indexers.map((idx) =>
      fetchLatestNewznabFeed(idx, {
        query: opts.q || '1080p',
        categories: idx.categories || '6000',
        limit: 45,
        offset,
        timeoutMs: 8000,
      }).catch(() => [])
    )
  );

  const combined = batches.flat();
  const seen = new Set<string>();
  const results: NormalizedMediaItem[] = [];

  for (const item of combined) {
    const rawTitle = item.title?.trim();
    if (!rawTitle) continue;
    const info = parseReleaseInfo(rawTitle);
    if (info.isJunk) continue;

    const { title, date } = cleanReleaseTitle(rawTitle);
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const id = toBase64Url(JSON.stringify({ t: title, d: date }));
    results.push({
      id,
      source: 'nzb',
      kind: 'movie',
      title,
      date,
      description: `${rawTitle}\nDirect Usenet release (${info.resolution}) — guaranteed ${item.indexer} source.`,
      performers: [],
      tags: ['Adult Movie', info.resolution, item.indexer],
    });
  }

  return results;
}

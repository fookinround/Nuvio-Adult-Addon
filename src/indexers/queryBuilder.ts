import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';

const RESOLUTION_RANK: Record<IndexerResult['resolution'], number> = {
  '2160p': 4,
  '1080p': 3,
  '720p': 2,
  SD: 1,
};

const MIN_RES_RANK: Record<ResolvedConfig['minResolution'], number> = {
  any: 0,
  '720p': 2,
  '1080p': 3,
  '2160p': 4,
};

function cleanToken(str: string): string {
  return str
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(str: string): string[] {
  return cleanToken(str)
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Generates up to 3 tiered search queries tailored for adult Usenet/torrent releases.
 */
export function buildSearchQueries(item: NormalizedMediaItem): string[] {
  const queries: string[] = [];
  const pushUnique = (q: string) => {
    const trimmed = q.replace(/\s+/g, ' ').trim();
    if (trimmed.length >= 3 && !queries.includes(trimmed)) {
      queries.push(trimmed);
    }
  };

  // JAV: code is the gold-standard identifier (e.g. SSIS-123)
  if (item.kind === 'jav' && item.code) {
    pushUnique(item.code);
    const compact = item.code.replace(/[^a-zA-Z0-9]/g, '');
    if (compact !== item.code) pushUnique(compact);
  }

  const studio = item.site?.name?.trim();
  const primaryPerformer = item.performers[0]?.name?.trim();
  const shortDate = item.date ? item.date.slice(2).replace(/-/g, '.') : undefined; // YY.MM.DD

  if (item.kind === 'scene') {
    // Tier 1: Studio + YY.MM.DD + Performer (standard Usenet scene release convention)
    if (studio && shortDate && primaryPerformer) {
      pushUnique(`${studio} ${shortDate} ${primaryPerformer}`);
    } else if (studio && shortDate) {
      pushUnique(`${studio} ${shortDate}`);
    }

    // Tier 2: Studio + Scene Title
    if (studio && item.title) {
      pushUnique(`${studio} ${item.title}`);
    }

    // Tier 3: Performer + Scene Title (or bare Title)
    if (primaryPerformer && item.title) {
      pushUnique(`${primaryPerformer} ${item.title}`);
    } else if (item.title) {
      pushUnique(item.title);
    }
  } else {
    // Movies & JAV fallback
    const year = item.date?.slice(0, 4);
    if (item.title && year) pushUnique(`${item.title} ${year}`);
    if (studio && item.title) pushUnique(`${studio} ${item.title}`);
    if (item.title) pushUnique(item.title);
  }

  return queries.slice(0, 3);
}

export function parseReleaseInfo(title: string): {
  resolution: IndexerResult['resolution'];
  codec?: string;
  isJunk: boolean;
} {
  const lower = title.toLowerCase();

  let resolution: IndexerResult['resolution'] = 'SD';
  if (/\b(2160p|4k|uhd)\b/.test(lower)) {
    resolution = '2160p';
  } else if (/\b(1080p|fhd|fullhd)\b/.test(lower)) {
    resolution = '1080p';
  } else if (/\b(720p|hd)\b/.test(lower)) {
    resolution = '720p';
  }

  let codec: string | undefined;
  if (/\b(x265|h\.?265|hevc)\b/.test(lower)) codec = 'HEVC';
  else if (/\b(x264|h\.?264|avc)\b/.test(lower)) codec = 'H.264';
  else if (/\bav1\b/.test(lower)) codec = 'AV1';

  const isJunk =
    /\b(imageset|pictureset|photoset|picpack|sample|trailer|teaser|passworded|passprotected)\b/.test(
      lower
    ) || /\.(exe|scr|bat|msi|jpg|png|pdf|epub)\b/.test(lower);

  return { resolution, codec, isJunk };
}

/**
 * Computes a 0-100 relevance score comparing a Usenet/torrent release title to a NormalizedMediaItem.
 */
export function scoreCandidate(releaseTitle: string, item: NormalizedMediaItem): number {
  const normRelease = cleanToken(releaseTitle);
  const releaseCompact = normRelease.replace(/\s+/g, '');
  let score = 0;

  // JAV / scene code match is very strong
  if (item.code) {
    const codeCompact = cleanToken(item.code).replace(/\s+/g, '');
    if (codeCompact.length >= 4 && releaseCompact.includes(codeCompact)) {
      score += 65;
    }
  }

  // Studio name match
  if (item.site?.name) {
    const studioCompact = cleanToken(item.site.name).replace(/\s+/g, '');
    if (studioCompact.length >= 3 && releaseCompact.includes(studioCompact)) {
      score += 25;
    }
  }

  // Date match (YY.MM.DD or YYYY.MM.DD)
  if (item.date && item.date.length >= 10) {
    const yyyy = item.date.slice(0, 4);
    const yy = item.date.slice(2, 4);
    const mm = item.date.slice(5, 7);
    const dd = item.date.slice(8, 10);
    const fullDateRegex = new RegExp(`\\b(${yyyy}|${yy})[.\\-\\s_]${mm}[.\\-\\s_]${dd}\\b`);
    if (fullDateRegex.test(releaseTitle)) {
      score += 30;
    }
  }

  // Performer match (up to +25)
  let performerHits = 0;
  for (const performer of item.performers) {
    const pTokens = tokenize(performer.name);
    if (pTokens.length > 0 && pTokens.every((t) => normRelease.includes(t))) {
      performerHits += 1;
    }
  }
  if (performerHits > 0) {
    score += Math.min(25, performerHits * 15);
  }

  // Title token overlap (up to +30)
  const titleTokens = tokenize(item.title);
  if (titleTokens.length > 0) {
    const matched = titleTokens.filter((t) => normRelease.includes(t)).length;
    score += Math.round((matched / titleTokens.length) * 30);
  }

  return Math.min(100, score);
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return 'Unknown size';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 ** 2);
  return `${Math.round(mb)} MB`;
}

export function rankAndFilterResults(
  results: IndexerResult[],
  config: ResolvedConfig
): IndexerResult[] {
  const minRank = MIN_RES_RANK[config.minResolution] ?? 0;
  const maxBytes = config.maxSizeGb ? config.maxSizeGb * 1024 ** 3 : undefined;

  // Deduplicate by cacheHash / infoHash / normalized title
  const seen = new Set<string>();
  const filtered: IndexerResult[] = [];

  for (const item of results) {
    if (config.cachedOnly && !item.cached) continue;
    if (RESOLUTION_RANK[item.resolution] < minRank) continue;
    if (maxBytes && item.sizeBytes > maxBytes) continue;
    if (item.sizeBytes > 0 && item.sizeBytes < 15 * 1024 * 1024) continue; // ignore < 15MB samples

    const dedupeKey =
      item.infoHash?.toLowerCase() ||
      item.cacheHash?.toLowerCase() ||
      `${item.protocol}:${cleanToken(item.title)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    filtered.push(item);
  }

  return filtered.sort((a, b) => {
    // 1. Cached first
    const cacheDiff = Number(Boolean(b.cached)) - Number(Boolean(a.cached));
    if (cacheDiff !== 0) return cacheDiff;

    // 2. Match score tier (buckets of 15 points so high-res wins within similar match quality)
    const scoreTierDiff = Math.floor(b.matchScore / 15) - Math.floor(a.matchScore / 15);
    if (scoreTierDiff !== 0) return scoreTierDiff;

    // 3. Resolution (4K > 1080p > 720p > SD)
    const resDiff = RESOLUTION_RANK[b.resolution] - RESOLUTION_RANK[a.resolution];
    if (resDiff !== 0) return resDiff;

    // 4. Usenet slightly preferred over torrent when tied
    if (a.protocol !== b.protocol) {
      return a.protocol === 'usenet' ? -1 : 1;
    }

    // 5. Larger file size (usually higher bitrate)
    return b.sizeBytes - a.sizeBytes;
  });
}

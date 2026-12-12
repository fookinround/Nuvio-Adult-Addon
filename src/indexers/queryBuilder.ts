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

function compactAlphaNum(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function compactStudioName(studio: string): string {
  return studio.replace(/['’`]/g, '').replace(/[^a-zA-Z0-9]+/g, '').trim();
}

function shortTitleWords(title: string, performer?: string): string {
  const perfTokens = new Set(performer ? tokenize(performer) : []);
  const words = tokenize(title).filter(
    (w) => !perfTokens.has(w) && !['the', 'and', 'with', 'for', 'her', 'his', 'from', 'into'].includes(w)
  );
  return words.slice(0, 4).join(' ');
}

function isFemale(gender?: string): boolean {
  if (!gender) return false;
  const g = gender.trim().toUpperCase();
  return g === 'FEMALE' || g === 'F' || g === 'WOMAN';
}

function pickPrimaryPerformerObj(item: NormalizedMediaItem) {
  return item.performers.find((p) => isFemale(p.gender)) || item.performers[0];
}

function pickPrimaryPerformer(item: NormalizedMediaItem): string | undefined {
  const perf = pickPrimaryPerformerObj(item);
  if (!perf) return undefined;

  const normTitle = cleanToken(item.title);
  // If one of the performer's StashDB aliases appears directly in the scene title (e.g. "Pixel Pixie" for "Charice Pixel Pixie"), prefer it
  const aliases = (perf.aliases || [])
    .map((a) => a.trim())
    .filter((a) => a.length >= 3);
  const aliasInTitle = aliases.find((a) => normTitle.includes(cleanToken(a)));
  if (aliasInTitle) return aliasInTitle;

  const name = perf.name.trim();
  const words = name.split(/\s+/);
  // For 3+ word StashDB names (e.g. "Charice Pixel Pixie"), check if the last 2 words appear in the title
  if (words.length >= 3) {
    const lastTwo = words.slice(-2).join(' ');
    if (normTitle.includes(cleanToken(lastTwo))) return lastTwo;
  }

  return name;
}

/**
 * Generates up to 5 tiered search queries tailored for real-world adult Usenet & torrent naming:
 * e.g. `AuntJudysXXX.26.12.04.Dee.Williams.XXX.1080p.MP4-WRB`
 * or `GrandMams.26.12.05.Sarah.Nowakova.Solo.XXX.2160p` (alias-credited releases)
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

  const rawStudio = item.site?.name?.trim();
  const studioCompact = rawStudio ? compactStudioName(rawStudio) : undefined;
  const primaryPerformer = pickPrimaryPerformer(item);
  const shortDate = item.date ? item.date.slice(2).replace(/-/g, '.') : undefined; // YY.MM.DD
  const shortTitle = shortTitleWords(item.title, primaryPerformer);

  if (item.kind === 'scene') {
    // Tier 1: Concatenated Studio + Female Performer (matches even with date drift)
    if (studioCompact && primaryPerformer) {
      pushUnique(`${studioCompact} ${primaryPerformer}`);
    }

    // Tier 2: Concatenated Studio + Date (matches even when the studio credits a different performer alias!)
    if (studioCompact && shortDate) {
      pushUnique(`${studioCompact} ${shortDate}`);
    }

    // Tier 3: Date + Female Performer (matches even when network/sub-site name differs)
    if (shortDate && primaryPerformer) {
      pushUnique(`${shortDate} ${primaryPerformer}`);
    }

    // Tier 4: Female Performer alone (broad net; scoreCandidate strictly filters by studio/date/title)
    if (primaryPerformer) {
      pushUnique(primaryPerformer);
    }

    // Tier 5: Compact Studio + Short Title (fallback when performer is missing or title-based release)
    if (studioCompact && shortTitle) {
      pushUnique(`${studioCompact} ${shortTitle}`);
    } else if (shortTitle) {
      pushUnique(shortTitle);
    }
  } else {
    // Movies & JAV fallback
    const year = item.date?.slice(0, 4);
    if (shortTitle && year) pushUnique(`${shortTitle} ${year}`);
    if (studioCompact && shortTitle) pushUnique(`${studioCompact} ${shortTitle}`);
    if (primaryPerformer && shortTitle) pushUnique(`${primaryPerformer} ${shortTitle}`);
    if (item.title) pushUnique(item.title);
  }

  return queries.slice(0, 5);
}

export function parseReleaseInfo(title: string): {
  resolution: IndexerResult['resolution'];
  codec?: string;
  isJunk: boolean;
} {
  const lower = title.toLowerCase();

  let resolution: IndexerResult['resolution'] = 'SD';
  if (/\b(2160p|4k|uhd|6k|8k)\b/.test(lower)) {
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

function extractReleaseDateMs(releaseTitle: string): number | null {
  // Match YYYY.MM.DD or YY.MM.DD (separated by . - _ or space)
  const ymd = releaseTitle.match(/(?:^|[^0-9])(\d{2,4})[.\-\s_](\d{2})[.\-\s_](\d{2})(?:$|[^0-9])/);
  if (ymd) {
    let year = Number.parseInt(ymd[1], 10);
    const month = Number.parseInt(ymd[2], 10);
    const day = Number.parseInt(ymd[3], 10);
    if (year < 100) year += 2000;
    if (year >= 1990 && year <= 2035 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return Date.UTC(year, month - 1, day);
    }
  }
  // Match DD.MM.YYYY
  const dmy = releaseTitle.match(/(?:^|[^0-9])(\d{2})[.\-\s_](\d{2})[.\-\s_](20\d{2})(?:$|[^0-9])/);
  if (dmy) {
    const day = Number.parseInt(dmy[1], 10);
    const month = Number.parseInt(dmy[2], 10);
    const year = Number.parseInt(dmy[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return Date.UTC(year, month - 1, day);
    }
  }
  return null;
}

/**
 * Computes a 0-100 relevance score comparing a Usenet/torrent release title to a NormalizedMediaItem.
 */
export function scoreCandidate(releaseTitle: string, item: NormalizedMediaItem): number {
  const normRelease = cleanToken(releaseTitle);
  const releaseCompact = compactAlphaNum(releaseTitle);
  let score = 0;

  // JAV / scene code match is very strong
  if (item.code) {
    const codeCompact = compactAlphaNum(item.code);
    if (codeCompact.length >= 4 && releaseCompact.includes(codeCompact)) {
      score += 65;
    }
  }

  // Studio name match (full compact match or stripped of trailing xxx/com)
  if (item.site?.name) {
    const studioCompact = compactAlphaNum(item.site.name);
    const studioBase = studioCompact.replace(/(xxx|com|net|tv)$/, '');
    if (studioCompact.length >= 3 && releaseCompact.includes(studioCompact)) {
      score += 30;
    } else if (studioBase.length >= 4 && releaseCompact.includes(studioBase)) {
      score += 20;
    }
  }

  // Date match (exact day = +35, within ±3 days = +25 to handle Usenet/torrent rip lag)
  if (item.date && item.date.length >= 10) {
    const targetMs = Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`);
    const relMs = extractReleaseDateMs(releaseTitle);
    if (!Number.isNaN(targetMs) && relMs !== null) {
      const diffDays = Math.abs(relMs - targetMs) / (1000 * 60 * 60 * 24);
      if (diffDays === 0) score += 35;
      else if (diffDays <= 3) score += 25;
    }
  }

  // Performer match: strongly weight female lead performer(s) over male co-stars (including aliases)
  let femaleHits = 0;
  let otherHits = 0;
  for (const performer of item.performers) {
    const candidateNames = [performer.name, ...(performer.aliases || [])].filter(
      (n) => n && n.trim().length >= 3
    );
    const matched = candidateNames.some((cand) => {
      const pTokens = tokenize(cand);
      if (pTokens.length === 0) return false;
      if (pTokens.every((t) => normRelease.includes(t))) return true;
      // For 3+ word names (e.g. "Charice Pixel Pixie"), matching 2+ distinct words counts
      if (pTokens.length >= 3) {
        const hits = pTokens.filter((t) => normRelease.includes(t)).length;
        if (hits >= 2) return true;
      }
      return false;
    });
    if (matched) {
      if (isFemale(performer.gender) || !performer.gender) {
        femaleHits += 1;
      } else {
        otherHits += 1;
      }
    }
  }
  if (femaleHits > 0) {
    score += Math.min(35, femaleHits * 25);
  } else if (otherHits > 0) {
    score += 5;
  }

  // Title token overlap (up to +25, ignoring performer name & stop words)
  const titleTokens = tokenize(shortTitleWords(item.title, pickPrimaryPerformer(item)));
  if (titleTokens.length > 0) {
    const matched = titleTokens.filter((t) => normRelease.includes(t)).length;
    score += Math.round((matched / titleTokens.length) * 25);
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

    // 3. For uncached Usenet, prefer fast-loading 1080p (<= 3GB) over huge multi-GB 4K archives
    if (!a.cached && !b.cached && a.protocol === 'usenet' && b.protocol === 'usenet') {
      const aFast = a.resolution === '1080p' && a.sizeBytes > 0 && a.sizeBytes <= 3 * 1024 ** 3;
      const bFast = b.resolution === '1080p' && b.sizeBytes > 0 && b.sizeBytes <= 3 * 1024 ** 3;
      if (aFast !== bFast) return aFast ? -1 : 1;
    }

    // 4. Resolution (4K > 1080p > 720p > SD)
    const resDiff = RESOLUTION_RANK[b.resolution] - RESOLUTION_RANK[a.resolution];
    if (resDiff !== 0) return resDiff;

    // 5. Usenet slightly preferred over torrent when tied
    if (a.protocol !== b.protocol) {
      return a.protocol === 'usenet' ? -1 : 1;
    }

    // 6. For uncached Usenet, smaller file downloads & extracts faster; for cached, higher bitrate wins
    if (!a.cached && !b.cached && a.protocol === 'usenet' && a.sizeBytes > 0 && b.sizeBytes > 0) {
      return a.sizeBytes - b.sizeBytes;
    }
    return b.sizeBytes - a.sizeBytes;
  });
}

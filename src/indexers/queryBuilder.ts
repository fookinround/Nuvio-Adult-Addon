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

function foldDiacritics(str: string): string {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function cleanToken(str: string): string {
  return foldDiacritics(str)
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
  return foldDiacritics(str).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function compactStudioName(studio: string): string {
  return foldDiacritics(studio).replace(/['’`]/g, '').replace(/[^a-zA-Z0-9]+/g, '').trim();
}

const STUDIO_ABBREVIATIONS: Record<string, string[]> = {
  '50plusmilfs': ['pml', '50plusmilf'],
  '60plusmilfs': ['60plusmilf'],
  '40somethingmag': ['40something'],
  myfriendshotmom: ['mfhm', 'myfh'],
  myfirstsexteacher: ['mfst'],
  naughtyamerica: ['na'],
  realitykings: ['rk'],
  brazzersexxtra: ['brazzers', 'bz'],
  brazzers: ['bz'],
  auntjudysxxx: ['auntjudys'],
  momsbangteens: ['mbt'],
  momsteachsex: ['mts'],
};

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

function getFemalePerformers(item: NormalizedMediaItem) {
  const females = item.performers.filter((p) => isFemale(p.gender));
  return females.length > 0 ? females : item.performers;
}

function pickBestNameForPerformer(
  perf: NormalizedMediaItem['performers'][number],
  title: string
): string {
  // 1. StashDB scene-specific credit (`as`) is the highest-accuracy name for that exact release
  if (perf.creditedAs && perf.creditedAs.trim().length >= 3) {
    return foldDiacritics(perf.creditedAs.trim());
  }

  const normTitle = cleanToken(title);
  // 2. If a known alias appears directly in the scene title (e.g. "Pixel Pixie" for "Charice Pixel Pixie"), prefer it
  const aliases = (perf.aliases || [])
    .map((a) => foldDiacritics(a.trim()))
    .filter((a) => a.length >= 3);
  const aliasInTitle = aliases.find((a) => normTitle.includes(cleanToken(a)));
  if (aliasInTitle) return aliasInTitle;

  const name = foldDiacritics(perf.name.trim());
  const words = name.split(/\s+/);
  // 3. For 3+ word StashDB names, check if the last 2 words appear in the title
  if (words.length >= 3) {
    const lastTwo = words.slice(-2).join(' ');
    if (normTitle.includes(cleanToken(lastTwo))) return lastTwo;
  }

  return name;
}

function pickPrimaryPerformer(item: NormalizedMediaItem): string | undefined {
  const perf = getFemalePerformers(item)[0];
  return perf ? pickBestNameForPerformer(perf, item.title) : undefined;
}

export interface SearchQueryWaves {
  wave1: string[];
  wave2: string[];
}

/**
 * Generates a two-wave search plan tailored for real-world adult Usenet & torrent naming:
 * - Wave 1 (run in parallel): high-precision Studio+Performer, Studio+Date, Date+Performer
 * - Wave 2 (fallback if Wave 1 lacks instant/strong hits): broad Performer/Canonical/Co-star, Parent Network, Studio+Title
 */
export function buildSearchQueryWaves(item: NormalizedMediaItem): SearchQueryWaves {
  const wave1: string[] = [];
  const wave2: string[] = [];
  const seen = new Set<string>();

  const pushTo = (target: string[], q: string) => {
    const trimmed = foldDiacritics(q).replace(/\s+/g, ' ').trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length >= 3 && !seen.has(key)) {
      seen.add(key);
      target.push(trimmed);
    }
  };

  // JAV: code is the gold-standard identifier (e.g. SSIS-123)
  if (item.kind === 'jav' && item.code) {
    pushTo(wave1, item.code);
    const compact = item.code.replace(/[^a-zA-Z0-9]/g, '');
    if (compact !== item.code) pushTo(wave1, compact);
  }

  const rawStudio = item.site?.name?.trim();
  const studioCompact = rawStudio ? compactStudioName(rawStudio) : undefined;
  const rawNetwork = item.site?.network?.trim();
  const networkCompact = rawNetwork ? compactStudioName(rawNetwork) : undefined;

  const females = getFemalePerformers(item);
  const leadPerf = females[0];
  const secondPerf = females[1];
  const primaryPerformer = leadPerf ? pickBestNameForPerformer(leadPerf, item.title) : undefined;
  const canonicalPerformer = leadPerf ? foldDiacritics(leadPerf.name.trim()) : undefined;
  const secondPerformer = secondPerf ? pickBestNameForPerformer(secondPerf, item.title) : undefined;

  const shortDate = item.date ? item.date.slice(2).replace(/-/g, '.') : undefined; // YY.MM.DD
  const shortTitle = shortTitleWords(item.title, primaryPerformer);

  if (item.kind === 'scene') {
    const year = item.date?.slice(0, 4);
    // Wave 1: High-precision complementary queries run in parallel
    if (studioCompact && primaryPerformer) {
      pushTo(wave1, `${studioCompact} ${primaryPerformer}`);
    }
    if (studioCompact && shortDate) {
      pushTo(wave1, `${studioCompact} ${shortDate}`);
    }
    if (shortDate && primaryPerformer) {
      pushTo(wave1, `${shortDate} ${primaryPerformer}`);
    }
    if (primaryPerformer && shortTitle) {
      pushTo(wave1, `${primaryPerformer} ${shortTitle}`);
    }

    // Wave 2: Broader cross-referenced, full-alias & archive fallbacks
    if (primaryPerformer && year) {
      pushTo(wave2, `${primaryPerformer} ${year}`);
    }
    if (primaryPerformer && shortTitle) {
      pushTo(wave2, `${primaryPerformer} ${shortTitle}`);
    }
    if (primaryPerformer) {
      pushTo(wave2, primaryPerformer);
    }
    if (
      canonicalPerformer &&
      primaryPerformer &&
      canonicalPerformer.toLowerCase() !== primaryPerformer.toLowerCase()
    ) {
      pushTo(wave2, studioCompact ? `${studioCompact} ${canonicalPerformer}` : canonicalPerformer);
    }
    // Search ALL known StashDB aliases & alternate spellings for lead female performer
    if (leadPerf?.aliases?.length) {
      for (const rawAlias of leadPerf.aliases) {
        const alias = foldDiacritics(rawAlias.trim());
        if (alias.length < 4) continue;
        if (alias.toLowerCase() === (primaryPerformer || '').toLowerCase()) continue;
        if (alias.toLowerCase() === (canonicalPerformer || '').toLowerCase()) continue;
        pushTo(wave2, studioCompact ? `${studioCompact} ${alias}` : year ? `${alias} ${year}` : alias);
      }
    }
    if (
      networkCompact &&
      networkCompact.toLowerCase() !== (studioCompact || '').toLowerCase() &&
      primaryPerformer
    ) {
      pushTo(wave2, `${networkCompact} ${primaryPerformer}`);
    }
    if (secondPerformer) {
      pushTo(wave2, studioCompact ? `${studioCompact} ${secondPerformer}` : secondPerformer);
    }
    if (studioCompact && shortTitle) {
      pushTo(wave2, `${studioCompact} ${shortTitle}`);
    } else if (shortTitle) {
      pushTo(wave2, shortTitle);
    }
  } else {
    // Full Movies & JAV: lead with exact title, volume/number variants (Vol 8 / 08 / 8),
    // apostrophe-stripped title, studio + title, and title + year
    const year = item.date?.slice(0, 4);
    const cleanMovieTitle = foldDiacritics(item.title || '')
      .replace(/\.\.\./g, ' ')
      .replace(/['’`]/g, '')
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanMovieTitle) {
      pushTo(wave1, cleanMovieTitle);

      // Normalize trailing volume numbers: "MILF Jugs Vol 8" <-> "MILF Jugs 8" <-> "MILF Jugs 08"
      const volMatch = cleanMovieTitle.match(/^(.*?)\s+(?:vol\.?|volume|#)?\s*0*(\d{1,2})$/i);
      if (volMatch) {
        const base = volMatch[1].trim();
        const num = Number.parseInt(volMatch[2], 10);
        if (base.length >= 3 && Number.isFinite(num)) {
          const plain = `${base} ${num}`;
          const padded = num < 10 ? `${base} 0${num}` : undefined;
          const withVol = `${base} Vol ${num}`;
          pushTo(wave1, plain);
          if (padded) pushTo(wave1, padded);
          pushTo(wave2, withVol);
        }
      }

      if (studioCompact) pushTo(wave1, `${studioCompact} ${cleanMovieTitle}`);
      if (year) pushTo(wave2, `${cleanMovieTitle} ${year}`);
    }
    if (shortTitle && year) pushTo(wave2, `${shortTitle} ${year}`);
    if (primaryPerformer && studioCompact) pushTo(wave2, `${studioCompact} ${primaryPerformer}`);
    if (primaryPerformer && cleanMovieTitle) pushTo(wave2, `${primaryPerformer} ${cleanMovieTitle}`);
  }

  return {
    wave1: wave1.slice(0, 4),
    wave2: wave2.slice(0, 6),
  };
}

export function buildSearchQueries(item: NormalizedMediaItem): string[] {
  const { wave1, wave2 } = buildSearchQueryWaves(item);
  return [...wave1, ...wave2];
}

export function parseReleaseInfo(title: string): {
  resolution: IndexerResult['resolution'];
  codec?: string;
  container: 'mp4' | 'mkv' | 'other';
  isJunk: boolean;
  isCompilation: boolean;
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

  let container: 'mp4' | 'mkv' | 'other' = 'other';
  if (/(\.mp4|\.m4v|\.mov|\bmp4\b)/i.test(lower)) container = 'mp4';
  else if (/(\.mkv|\bmkv\b)/i.test(lower)) container = 'mkv';

  const isVr =
    /\b(vr|180x180|360|oculus|quest|sbs|fisheye|3dh|mkv180|gearvr|cardboard|vr180|lr_180|tb_180)\b/.test(
      lower
    );

  const isJunk =
    isVr ||
    /\b(imageset|pictureset|photoset|picpack|sample|trailer|teaser|passworded|passprotected)\b/.test(
      lower
    ) ||
    /\.(exe|scr|bat|msi|jpg|png|pdf|epub)\b/.test(lower);

  const isCompilation =
    /\b(compilation|comp|best\s*of|megapack|site\s*rip|siterip|pack|collection|marathon|complete\s*collection)\b/.test(
      lower
    );

  return { resolution, codec, container, isJunk, isCompilation };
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
  const releaseTokens = new Set(tokenize(releaseTitle));
  const releaseCompact = compactAlphaNum(releaseTitle);
  let score = 0;

  // JAV / scene code match is very strong
  if (item.code) {
    const codeCompact = compactAlphaNum(item.code);
    if (codeCompact.length >= 4 && releaseCompact.includes(codeCompact)) {
      score += 65;
    }
  }

  // Studio / Parent Network / Studio Abbreviation match
  let studioMatched = false;
  if (item.site?.name) {
    const studioCompact = compactAlphaNum(item.site.name);
    const studioBase = studioCompact.replace(/(xxx|com|net|tv)$/, '');
    const abbrevs = STUDIO_ABBREVIATIONS[studioCompact] || [];
    if (studioCompact.length >= 3 && releaseCompact.includes(studioCompact)) {
      score += 30;
      studioMatched = true;
    } else if (studioBase.length >= 4 && releaseCompact.includes(studioBase)) {
      score += 22;
      studioMatched = true;
    } else if (abbrevs.some((ab) => releaseTokens.has(ab) || (ab.length >= 4 && releaseCompact.includes(ab)))) {
      score += 20;
      studioMatched = true;
    }
  }
  if (!studioMatched && item.site?.network) {
    const netCompact = compactAlphaNum(item.site.network);
    const netBase = netCompact.replace(/(network|mediagroup|group|xxx|com|net|tv)$/, '');
    if (netCompact.length >= 4 && releaseCompact.includes(netCompact)) {
      score += 20;
    } else if (netBase.length >= 4 && releaseCompact.includes(netBase)) {
      score += 18;
    }
  }

  // Date match (exact day = +35, ±3d = +25, ±7d = +18, ±30d = +12, same year = +8)
  let dateMatched = false;
  if (item.date && item.date.length >= 10) {
    const targetMs = Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`);
    const relMs = extractReleaseDateMs(releaseTitle);
    if (!Number.isNaN(targetMs) && relMs !== null) {
      const diffDays = Math.abs(relMs - targetMs) / (1000 * 60 * 60 * 24);
      if (diffDays === 0) {
        score += 35;
        dateMatched = true;
      } else if (diffDays <= 3) {
        score += 25;
        dateMatched = true;
      } else if (diffDays <= 7) {
        score += 18;
        dateMatched = true;
      } else if (diffDays <= 30) {
        score += 12;
        dateMatched = true;
      }
    }
    if (!dateMatched) {
      const year = item.date.slice(0, 4);
      if (year && new RegExp(`(?:^|[^0-9])${year}(?:$|[^0-9])`).test(releaseTitle)) {
        score += 8;
      }
    }
  }

  // Performer match: strongly weight female lead performer(s) over male co-stars (including creditedAs & all aliases)
  let femaleHits = 0;
  let otherHits = 0;
  for (const performer of item.performers) {
    const candidateNames = [
      performer.creditedAs,
      performer.name,
      ...(performer.aliases || []),
    ].filter((n): n is string => Boolean(n && n.trim().length >= 3));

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
  let titleHits = 0;
  if (titleTokens.length > 0) {
    titleHits = titleTokens.filter((t) => normRelease.includes(t)).length;
    score += Math.round((titleHits / titleTokens.length) * 25);
  }

  // Full Movie DVD title & strict volume-number matching (prevents wrong-volume & substring false positives)
  if (item.kind === 'movie') {
    const cleanMovie = cleanToken(item.title)
      .replace(/\b(vol|volume)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const movieWords = cleanMovie.split(' ').filter((w) => w.length >= 2 || /^\d+$/.test(w));

    // Tokenize release with leading-zero normalization (e.g. "08" -> "8", "vol08" -> "vol" + "8")
    const releaseNormTokens = new Set(
      normRelease
        .replace(/\bvol(?:ume)?\s*0*(\d+)\b/g, 'vol $1')
        .split(' ')
        .map((t) => t.replace(/^0+(\d+)$/, '$1'))
        .filter(Boolean)
    );

    // Check if the movie title specifies a volume/installment number (e.g. "MILF Jugs 8", "Ass Fucked Moms 2")
    const volMatch = cleanMovie.match(/^(.*?)\s+0*(\d{1,2})$/);
    const expectedVol = volMatch ? String(Number.parseInt(volMatch[2], 10)) : null;

    if (expectedVol && !releaseNormTokens.has(expectedVol)) {
      // Wrong or missing volume number (e.g. matched "MILF Jugs 14" or "2024 mp4" instead of "MILF Jugs 8")
      return Math.min(score, 15);
    }

    if (movieWords.length > 0) {
      const matchedWords = movieWords.filter((w) => {
        const wNorm = w.replace(/^0+(\d+)$/, '$1');
        return releaseNormTokens.has(wNorm);
      }).length;
      const ratio = matchedWords / movieWords.length;

      // For short generic titles (<= 3 words without volume number, e.g. "Fresh And Wet"),
      // require the exact consecutive phrase or studio/performer corroboration
      const hasConsecutivePhrase =
        cleanMovie.length >= 6 &&
        new RegExp(`(?:^|\\s)${cleanMovie.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\s)`).test(
          normRelease
        );

      if (ratio >= 0.99 && movieWords.length >= 2) {
        if (movieWords.length <= 3 && !expectedVol && !hasConsecutivePhrase && !studioMatched && femaleHits === 0) {
          score = Math.min(score, 30);
        } else {
          score = Math.max(score, 68);
        }
      } else if (ratio >= 0.8 && matchedWords >= 3 && (!expectedVol || releaseNormTokens.has(expectedVol))) {
        score = Math.max(score, 52);
      }
    }
  }

  // Relaxed niche/indie boost: Performer + (2+ title words OR date within ±30d) is a reliable niche match
  if (femaleHits > 0 && (titleHits >= 2 || dateMatched) && score < 40) {
    score = 40;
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

// 1080p ranked #1 for fastest instant iPad scrubbing, then 4K, 720p, SD
const IPAD_RES_PREFERENCE: Record<IndexerResult['resolution'], number> = {
  '1080p': 4,
  '2160p': 3,
  '720p': 2,
  SD: 1,
};

function providerRank(item: IndexerResult): number {
  if (item.protocol !== 'easynews' && item.cached) return 4; // TorBox Cached (Australian CDN) #1
  if (item.protocol === 'easynews') return 3; // Easynews (LAX) #2
  if (item.protocol === 'torrent') return 2; // Real-Debrid / TorBox torrent #3
  return 1; // Uncached Usenet NZB (only shown when 0 instant streams exist)
}

function is1080pSweetSpot(item: IndexerResult): boolean {
  if (item.resolution !== '1080p' || !item.sizeBytes) return false;
  return item.sizeBytes >= 1 * 1024 ** 3 && item.sizeBytes <= 3.5 * 1024 ** 3;
}

export function rankAndFilterResults(
  results: IndexerResult[],
  config: ResolvedConfig,
  opts: { includeUncachedFallback?: boolean } = {}
): IndexerResult[] {
  const minRank = opts.includeUncachedFallback ? 0 : (MIN_RES_RANK[config.minResolution] ?? 0);
  const maxBytes = config.maxSizeGb ? config.maxSizeGb * 1024 ** 3 : undefined;

  // Deduplicate per provider/protocol so we keep one best copy per provider as instant backups
  const seen = new Set<string>();
  const filtered: IndexerResult[] = [];

  for (const item of results) {
    // Hide uncached Usenet NZBs unless includeUncachedFallback is explicitly requested (0 instant streams)
    if (!opts.includeUncachedFallback && item.protocol === 'usenet' && !item.cached) continue;
    if (!opts.includeUncachedFallback && config.cachedOnly && !item.cached) continue;
    if (RESOLUTION_RANK[item.resolution] < minRank) continue;
    if (maxBytes && item.sizeBytes > maxBytes) continue;
    if (item.sizeBytes > 0 && item.sizeBytes < 15 * 1024 * 1024) continue; // ignore < 15MB samples

    const dedupeKey = `${item.protocol}:${
      item.infoHash?.toLowerCase() || item.cacheHash?.toLowerCase() || cleanToken(item.title)
    }`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    filtered.push({
      ...item,
      isCompilation: Boolean(item.isCompilation || item.sizeBytes > 12 * 1024 ** 3),
    });
  }

  return filtered.sort((a, b) => {
    // 1. Keep compilations at the very bottom as a last-resort fallback
    const compDiff = Number(Boolean(a.isCompilation)) - Number(Boolean(b.isCompilation));
    if (compDiff !== 0) return compDiff;

    // 2. Provider tier: Easynews #1 -> TorBox Cached #2 -> Torrent/RD #3 -> Uncached NZB #4
    const provDiff = providerRank(b) - providerRank(a);
    if (provDiff !== 0) return provDiff;

    // 3. Match score tier (buckets of 15 points)
    const scoreTierDiff = Math.floor(b.matchScore / 15) - Math.floor(a.matchScore / 15);
    if (scoreTierDiff !== 0) return scoreTierDiff;

    // 4. Strongly prefer fast-seek .mp4 over .mkv (critical for instant iPad scrubbing)
    const aMp4 = a.container === 'mp4' ? 2 : a.container === 'mkv' ? 0 : 1;
    const bMp4 = b.container === 'mp4' ? 2 : b.container === 'mkv' ? 0 : 1;
    if (aMp4 !== bMp4) return bMp4 - aMp4;

    // 5. Resolution: 1080p first for fast iPad scrubbing, then 4K, 720p, SD
    const resDiff = IPAD_RES_PREFERENCE[b.resolution] - IPAD_RES_PREFERENCE[a.resolution];
    if (resDiff !== 0) return resDiff;

    // 6. Prefer H.264 for widest iPad hardware-decoding compatibility & fastest scrubbing
    const aH264 = a.codec === 'H.264' ? 1 : 0;
    const bH264 = b.codec === 'H.264' ? 1 : 0;
    if (aH264 !== bH264) return bH264 - aH264;

    // 7. Prefer balanced 1.0-3.5 GB sweet spot for 1080p
    const aSweet = is1080pSweetSpot(a) ? 1 : 0;
    const bSweet = is1080pSweetSpot(b) ? 1 : 0;
    if (aSweet !== bSweet) return bSweet - aSweet;

    return b.sizeBytes - a.sizeBytes;
  });
}

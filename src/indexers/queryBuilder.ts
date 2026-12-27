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

export const MIN_SCENE_MATCH_SCORE = 55;
export const MIN_MOVIE_MATCH_SCORE = 60;
export const EXACT_MATCH_SCORE = 75;

export function getMinMatchScore(item: Pick<NormalizedMediaItem, 'kind'>): number {
  return item.kind === 'movie' ? MIN_MOVIE_MATCH_SCORE : MIN_SCENE_MATCH_SCORE;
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
  privatesociety: ['prvs'],
  pornmegaload: ['pml'],
  maturenl: ['mnl', 'mature.nl'],
  maturexxx: ['mxxx'],
  adultprime: ['ap'],
  score: ['scoreland', 'thescoregroup'],
  scoreland: ['score', 'thescoregroup'],
  thescoregroup: ['score', 'scoreland', '50plusmilfs', '60plusmilfs'],
  olderwomanfun: ['olderwomen', 'owf'],
  olderwomen: ['olderwomanfun', 'owf'],
  avalon: ['avalonvideo'],
};

const GENERIC_RELEASE_PREFIXES = new Set([
  'www',
  'xxx',
  'hd',
  '4k',
  '1080p',
  '720p',
  '2160p',
  'webdl',
  'web',
  'rip',
  'new',
  'mp4',
  'mkv',
  'xc',
  'xvx',
  'full',
  'scene',
  'video',
  'manyvids',
  'onlyfans',
  'clips4sale',
]);

const ADULT_SIGNAL_REGEX =
  /\b(xxx|milf|milfs|mature|granny|grannies|gilf|grandma|grandmas|cougar|cougars|bbw|busty|boobs|tits|titty|pussy|cock|dick|cunt|anal|creampie|blowjob|gangbang|threesome|orgy|lesbian|porn|nsfw|hardcore|brazzers|naughtyamerica|realitykings|score|scoreland|maturenl|maturexxx|pureplaymedia|laceystarr|auntjudys|myfriendshotmom|web[\s._-]*dl\.?xxx|xrated|adult)\b/i;

function normalizeArticleTitle(title: string): string {
  return title
    .trim()
    .replace(
      /^(.+?),\s+(the|a|an)(\s+(?:(?:vol\.?|volume|part|pt\.?)\s*(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx)|#\s*\d+|\d+|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx))?$/i,
      (_m, main: string, article: string, suffix?: string) => `${article} ${main}${suffix ?? ''}`
    );
}

function normalizeDottedAcronyms(title: string): string {
  return title.replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]?\.?/g, (match) => match.replace(/\./g, ''));
}

const ROMAN_TO_ARABIC: Record<string, number> = {
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
  xiii: 13,
  xiv: 14,
  xv: 15,
  xvi: 16,
  xvii: 17,
  xviii: 18,
  xix: 19,
  xx: 20,
};

const ARABIC_TO_ROMAN: Record<number, string> = Object.fromEntries(
  Object.entries(ROMAN_TO_ARABIC).map(([r, n]) => [n, r.toUpperCase()])
);

function romanToArabic(token: string): number | null {
  return ROMAN_TO_ARABIC[token.toLowerCase()] ?? null;
}

function arabicToRoman(num: number): string | null {
  return ARABIC_TO_ROMAN[num] ?? null;
}

function normalizeTrailingRomanVolume(clean: string): string {
  return clean.replace(
    /\s+(?:(?:vol|volume)\s+)?(ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx)$/i,
    (full, rom: string) => {
      const n = romanToArabic(rom);
      return n ? ` ${n}` : full;
    }
  );
}

function splitCamelStudio(studio: string): string {
  return foldDiacritics(studio)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/['’`]/g, '')
    .replace(/[^a-zA-Z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortTitleWords(title: string, performers?: string | string[], maxWords = 4): string {
  const perfTokens = new Set<string>();
  const list = Array.isArray(performers) ? performers : performers ? [performers] : [];
  for (const p of list) {
    for (const t of tokenize(p)) perfTokens.add(t);
  }
  const words = tokenize(normalizeArticleTitle(title)).filter(
    (w) =>
      !perfTokens.has(w) &&
      !['the', 'and', 'with', 'for', 'her', 'his', 'from', 'into', 'our', 'your', 'that', 'this'].includes(w)
  );
  return words.slice(0, maxWords).join(' ');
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
  const studioSpaced = rawStudio ? splitCamelStudio(rawStudio) : undefined;
  const studioAbbrevs = studioCompact ? STUDIO_ABBREVIATIONS[studioCompact.toLowerCase()] || [] : [];
  const rawNetwork = item.site?.network?.trim();
  const networkCompact = rawNetwork ? compactStudioName(rawNetwork) : undefined;

  const females = getFemalePerformers(item);
  const leadPerf = females[0];
  const secondPerf = females[1];
  const primaryPerformer = leadPerf ? pickBestNameForPerformer(leadPerf, item.title) : undefined;
  const canonicalPerformer = leadPerf ? foldDiacritics(leadPerf.name.trim()) : undefined;
  const secondPerformer = secondPerf ? pickBestNameForPerformer(secondPerf, item.title) : undefined;

  const shortDate = item.date ? item.date.slice(2).replace(/-/g, '.') : undefined; // YY.MM.DD
  const dmyDate =
    item.date && item.date.length >= 10
      ? `${item.date.slice(8, 10)}.${item.date.slice(5, 7)}.${item.date.slice(0, 4)}`
      : undefined; // DD.MM.YYYY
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

    // Wave 2: Canonical/co-star first, then spaced/abbreviated studio, DD.MM.YYYY, broad & archive fallbacks
    if (
      canonicalPerformer &&
      primaryPerformer &&
      canonicalPerformer.toLowerCase() !== primaryPerformer.toLowerCase()
    ) {
      pushTo(wave2, studioCompact ? `${studioCompact} ${canonicalPerformer}` : canonicalPerformer);
    }
    if (secondPerformer) {
      pushTo(wave2, studioCompact ? `${studioCompact} ${secondPerformer}` : secondPerformer);
    }
    if (studioSpaced && primaryPerformer && studioSpaced.toLowerCase() !== (studioCompact || '').toLowerCase()) {
      pushTo(wave2, `${studioSpaced} ${primaryPerformer}`);
    }
    if (studioAbbrevs[0] && shortDate) {
      pushTo(wave2, `${studioAbbrevs[0]} ${shortDate}`);
    }
    if (dmyDate && primaryPerformer) {
      pushTo(wave2, `${primaryPerformer} ${dmyDate}`);
    }
    if (primaryPerformer && year) {
      pushTo(wave2, `${primaryPerformer} ${year}`);
    }
    if (primaryPerformer && shortTitle) {
      pushTo(wave2, `${primaryPerformer} ${shortTitle}`);
    }
    if (primaryPerformer) {
      pushTo(wave2, primaryPerformer);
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
    if (studioCompact && shortTitle) {
      pushTo(wave2, `${studioCompact} ${shortTitle}`);
    } else if (shortTitle) {
      pushTo(wave2, shortTitle);
    }
  } else {
    // Full Movies & JAV: normalize trailing articles (", The") & dotted acronyms ("M.I.L.F." -> "MILF")
    // BEFORE cleaning, and expand Arabic <-> Roman <-> zero-padded <-> Vol/# volume variants
    const year = item.date?.slice(0, 4);
    const articleFixed = normalizeArticleTitle(foldDiacritics(item.title || ''));
    const acronymFixed = normalizeDottedAcronyms(articleFixed);
    const cleanMovieTitle = acronymFixed
      .replace(/\.\.\./g, ' ')
      .replace(/['’`]/g, '')
      .replace(/[^\w\s#-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanMovieTitle) {
      pushTo(wave1, cleanMovieTitle);

      // Normalize trailing volume numbers (Arabic OR Roman II–XX)
      const normalizedVolTitle = normalizeTrailingRomanVolume(cleanMovieTitle);
      const volMatch = normalizedVolTitle.match(/^(.*?)\s+(?:vol\.?|volume|#)?\s*0*(\d{1,2})$/i);
      if (volMatch) {
        const base = volMatch[1].trim();
        const num = Number.parseInt(volMatch[2], 10);
        if (base.length >= 3 && Number.isFinite(num)) {
          const plain = `${base} ${num}`;
          const padded = num < 10 ? `${base} 0${num}` : undefined;
          const withVol = `${base} Vol ${num}`;
          const withHash = `${base} #${num}`;
          const roman = arabicToRoman(num);
          pushTo(wave1, plain);
          if (padded) pushTo(wave1, padded);
          pushTo(wave2, withVol);
          pushTo(wave2, withHash);
          if (roman) pushTo(wave2, `${base} ${roman}`);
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
  isSplitScenes: boolean;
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
    /\b(vr|180x180|360|180deg|360deg|oculus|quest|sbs|fisheye|3dh|mkv180|gearvr|cardboard|vr180|vr360|lr_180|tb_180|psvr|sexlikereal|virtualrealporn|virtualtaboo|czechvr|vrbangers|wankzvr|badoinkvr|vrconk|vrhush|vrintimacy|vrsolos|vrporn|vrallure|vrcosplay|vrlatina|realjamvr|naughtyamericavr|milfvr|povvr|babevr|stripzvr|kinkvr|sexvr|fuckvr|pornvr)\b/.test(
      lower
    ) || /\b(?!dvr\b|nvr\b|avr\b|svr\b|ovr\b)[a-z]{3,}vr\b/.test(lower);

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

  const isSplitScenes = /\bsplit[\s._-]*scenes?\b/i.test(lower);

  return { resolution, codec, container, isJunk, isCompilation, isSplitScenes };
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

function extractReleaseYears(releaseTitle: string): number[] {
  const matches = releaseTitle.match(/(?:^|[^0-9])(199\d|20[0-3]\d)(?:$|[^0-9])/g) || [];
  const years: number[] = [];
  for (const m of matches) {
    const num = Number.parseInt(m.replace(/\D/g, ''), 10);
    if (num >= 1990 && num <= 2035 && !years.includes(num)) years.push(num);
  }
  return years;
}

function hasConsecutiveTokens(haystack: string[], needle: string[]): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function matchesPerformerName(
  cand: string,
  releaseWordList: string[],
  releaseWordSet: Set<string>,
  releaseCompact: string
): 'full' | 'single' | 'none' {
  const candWords = cleanToken(cand).split(/\s+/).filter(Boolean);
  if (candWords.length === 0) return 'none';

  // Single-word stage names (e.g. "Amanda", "Terra"): conservative whole-word match only
  if (candWords.length === 1) {
    return candWords[0].length >= 4 && releaseWordSet.has(candWords[0]) ? 'single' : 'none';
  }

  // Names containing a 1-letter initial (e.g. "Alexis C"): require exact consecutive token match
  if (candWords.some((w) => w.length === 1)) {
    return hasConsecutiveTokens(releaseWordList, candWords) !== -1 ? 'full' : 'none';
  }

  // 2+ word names (all length >= 2): whole-word match, compacted full name (>=7 chars), or 2+ words of 3+ word name
  if (candWords.every((w) => releaseWordSet.has(w))) return 'full';

  const candCompact = compactAlphaNum(cand);
  if (candCompact.length >= 7 && releaseCompact.includes(candCompact)) return 'full';

  if (candWords.length >= 3) {
    const hits = candWords.filter((w) => w.length >= 3 && releaseWordSet.has(w)).length;
    if (hits >= 2) return 'full';
  }

  return 'none';
}

function extractStudioPrefix(releaseTitle: string): string | null {
  const trimmed = releaseTitle.trim();
  const bracketMatch = trimmed.match(/^\[([A-Za-z0-9][A-Za-z0-9\s._\-]{1,28})\]/);
  if (bracketMatch) {
    const candidate = compactAlphaNum(bracketMatch[1]);
    if (candidate.length >= 3 && !GENERIC_RELEASE_PREFIXES.has(candidate)) {
      return candidate;
    }
  }

  const datePrefixMatch = trimmed.match(
    /^([A-Za-z0-9][A-Za-z0-9._\-\s]{1,28}?)[.\-\s_]+(?:\d{2,4})[.\-\s_]\d{2}[.\-\s_]\d{2}(?:$|[^0-9])/
  );
  if (datePrefixMatch) {
    const raw = datePrefixMatch[1].trim();
    // Skip prefixes that are just multiple words clearly representing a sentence
    const parts = raw.split(/[.\-\s_]+/).filter(Boolean);
    if (parts.length <= 3) {
      const candidate = compactAlphaNum(raw);
      if (candidate.length >= 3 && !GENERIC_RELEASE_PREFIXES.has(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

const ALLOWED_MOVIE_LEADING_WORDS = new Set([
  'the',
  'a',
  'an',
  'xxx',
  'webdl',
  'web',
  'dl',
  'dvdrip',
  'bdrip',
  'full',
  'movie',
  'hd',
  'fhd',
  'uhd',
  'new',
  'yurievij',
  'wrb',
  'ieva',
  'vsex',
  'ktr',
  'xfans',
  'score',
  'scoreland',
  'mature',
  'maturenl',
  'maturexxx',
  'pureplay',
  'pureplaymedia',
  'avalon',
  'laceystarr',
  'pornmegaload',
  'pml',
  'olderwomen',
  'mp4',
  'mkv',
]);

const VOLUME_JOINER_WORDS = new Set(['vol', 'volume', 'part', 'pt', 'no', 'num', 'chapter', 'disc', 'disk', 'cd']);

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Computes a 0-100 relevance score comparing a Usenet/torrent release title to a NormalizedMediaItem.
 */
export function scoreCandidate(
  releaseTitle: string,
  item: NormalizedMediaItem,
  opts: { requireAdultContext?: boolean } = {}
): number {
  const normRelease = cleanToken(releaseTitle);
  const releaseWordList = normRelease.split(/\s+/).filter(Boolean);
  const releaseWordSet = new Set(releaseWordList);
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
  let networkMatched = false;
  const studioWordTokens = new Set<string>();
  if (item.site?.name) {
    for (const w of cleanToken(item.site.name).split(/\s+/).filter(Boolean)) studioWordTokens.add(w);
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
    for (const w of cleanToken(item.site.network).split(/\s+/).filter(Boolean)) studioWordTokens.add(w);
    const netCompact = compactAlphaNum(item.site.network);
    const netBase = netCompact.replace(/(network|mediagroup|group|xxx|com|net|tv)$/, '');
    if (netCompact.length >= 4 && releaseCompact.includes(netCompact)) {
      score += 20;
      networkMatched = true;
    } else if (netBase.length >= 4 && releaseCompact.includes(netBase)) {
      score += 18;
      networkMatched = true;
    }
  }

  // Performer match: whole-word matching (preserves initials like "Alexis C", treats single-word names conservatively)
  let femaleFullHits = 0;
  let femaleSingleHits = 0;
  let otherHits = 0;
  const allPerformerNames: string[] = [];

  for (const performer of item.performers) {
    const candidateNames = [
      performer.creditedAs,
      performer.name,
      ...(performer.aliases || []),
    ].filter((n): n is string => Boolean(n && n.trim().length >= 3));
    if (performer.creditedAs) allPerformerNames.push(performer.creditedAs);
    if (performer.name) allPerformerNames.push(performer.name);

    let bestMatch: 'full' | 'single' | 'none' = 'none';
    for (const cand of candidateNames) {
      const m = matchesPerformerName(cand, releaseWordList, releaseWordSet, releaseCompact);
      if (m === 'full') {
        bestMatch = 'full';
        break;
      }
      if (m === 'single') bestMatch = 'single';
    }

    if (bestMatch !== 'none') {
      if (isFemale(performer.gender) || !performer.gender) {
        if (bestMatch === 'full') femaleFullHits += 1;
        else femaleSingleHits += 1;
      } else {
        otherHits += 1;
      }
    }
  }
  const femaleHits = femaleFullHits + femaleSingleHits;
  if (femaleFullHits > 0) {
    score += Math.min(40, femaleFullHits * 25);
  } else if (femaleSingleHits > 0) {
    score += 15;
  } else if (otherHits > 0) {
    score += 5;
  }

  // Whole-word title token overlap (excludes ALL performer names to avoid double counting)
  const titleTokens = tokenize(shortTitleWords(item.title, allPerformerNames, 6));
  let titleHits = 0;
  if (titleTokens.length > 0) {
    titleHits = titleTokens.filter(
      (t) =>
        releaseWordSet.has(t) ||
        (t.endsWith('s') && t.length >= 4 && releaseWordSet.has(t.slice(0, -1))) ||
        releaseWordSet.has(`${t}s`)
    ).length;
    score += Math.round((titleHits / titleTokens.length) * 25);
  }
  const titleRatio = titleTokens.length > 0 ? titleHits / titleTokens.length : 0;
  const hasStrongTitleMatch =
    (titleHits >= 2 && titleRatio >= 0.5) || (titleHits >= 3 && titleRatio >= 0.4);
  const hasVeryStrongTitleMatch = titleHits >= 3 && titleRatio >= 0.6;

  // ---- FULL MOVIE STRICT MATCHING ----
  if (item.kind === 'movie') {
    const normalizedMovieTitle = normalizeDottedAcronyms(normalizeArticleTitle(item.title || ''));
    const cleanMovie = normalizeTrailingRomanVolume(
      cleanToken(normalizedMovieTitle)
        .replace(/\b(vol|volume)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );

    // Strip dates, tech tags, and standalone 4-digit years BEFORE volume & title tokenizing
    // so month "09" in "22.09.2024" can never satisfy Volume "9"
    const releaseWithoutDates = normalizeDottedAcronyms(releaseTitle)
      .replace(/\b\d{2,4}[.\-_\s]\d{2}[.\-_\s]\d{2,4}\b/g, ' ')
      .replace(
        /\b(2160p|1080p|720p|480p|360p|4k|uhd|x264|x265|h\.?264|h\.?265|hevc|avc|web[\s._-]*dl|webrip|dvdrip|bdrip|mp4|mkv|avi|wmv|mov)\b/gi,
        ' '
      )
      .replace(/\b(?:19\d{2}|20\d{2})\b/g, ' ');

    const releaseTitleClean = normalizeTrailingRomanVolume(
      cleanToken(releaseWithoutDates)
        .replace(/\bvol(?:ume)?\s*0*(\d+)\b/g, 'vol $1')
        .replace(/\bvol(?:ume)?\s+(ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx)\b/gi, (_m, r: string) => {
          const n = romanToArabic(r);
          return n ? `vol ${n}` : _m;
        })
        .replace(/\s+/g, ' ')
        .trim()
    );
    const relTokens = releaseTitleClean
      .split(' ')
      .map((t) => t.replace(/^0+(\d+)$/, '$1'))
      .filter(Boolean);
    const relTokenSet = new Set(relTokens);

    const volMatch = cleanMovie.match(/^(.*?)\s+0*(\d{1,2})$/);
    const baseTitle = volMatch ? volMatch[1].trim() : cleanMovie;
    const expectedVol = volMatch ? String(Number.parseInt(volMatch[2], 10)) : null;
    const baseWords = baseTitle
      .split(' ')
      .map((w) => w.replace(/^0+(\d+)$/, '$1'))
      .filter((w) => w.length >= 2 || /^\d+$/.test(w));

    // Reject date-stamped single-scene site rips (e.g. pml.26.01.16.lexa.raider...) unless all base title words match
    const isDateStampedScene = /^[A-Za-z0-9]+[.\-\s_]\d{2}[.\-\s_]\d{2}[.\-\s_]\d{2}[.\-\s_]/.test(
      releaseTitle.trim()
    );
    if (isDateStampedScene) {
      const allBasePresent = baseWords.length > 0 && baseWords.every((w) => relTokenSet.has(w));
      if (!allBasePresent) return Math.min(score, 10);
    }

    // Locate base title phrase / trailing anchor in relTokens for adjacent volume verification
    const phraseIdx =
      baseWords.length >= 1 ? hasConsecutiveTokens(relTokens, baseWords) : -1;
    let anchorEndIdx = -1;
    if (phraseIdx !== -1) {
      anchorEndIdx = phraseIdx + baseWords.length;
    } else if (baseWords.length >= 2) {
      const tail2 = baseWords.slice(-2);
      const tailIdx = hasConsecutiveTokens(relTokens, tail2);
      if (tailIdx !== -1) anchorEndIdx = tailIdx + 2;
    }

    // Adjacent Volume Verification
    let adjacentNum: string | null = null;
    if (anchorEndIdx !== -1) {
      let inspect = anchorEndIdx;
      while (inspect < relTokens.length && inspect < anchorEndIdx + 2 && VOLUME_JOINER_WORDS.has(relTokens[inspect])) {
        inspect++;
      }
      if (inspect < relTokens.length && /^\d{1,2}$/.test(relTokens[inspect])) {
        adjacentNum = String(Number.parseInt(relTokens[inspect], 10));
      }
    }

    if (expectedVol) {
      if (anchorEndIdx !== -1) {
        if (adjacentNum !== expectedVol) {
          return Math.min(score, 10);
        }
      } else if (!relTokenSet.has(expectedVol)) {
        return Math.min(score, 10);
      }
    } else if (adjacentNum !== null) {
      const numVal = Number.parseInt(adjacentNum, 10);
      if (numVal >= 2 && numVal <= 99) {
        return Math.min(score, 10);
      }
    }

    // Mandatory title coverage
    if (baseWords.length === 0) return Math.min(score, 15);
    const matchedBase = baseWords.filter((w) => relTokenSet.has(w)).length;
    const baseRatio = matchedBase / baseWords.length;
    const hasConsecutiveBase =
      baseTitle.length >= 4 &&
      new RegExp(`(?:^|\\s)${escapeRegex(baseWords.join(' '))}(?:$|\\s)`).test(
        relTokens.join(' ')
      );

    if (baseRatio < 0.8 || (baseWords.length <= 3 && !hasConsecutiveBase)) {
      // Allow strict cast-anchored niche archive movies (e.g. older Avalon/Score uploads listing cast instead of full DVD title)
      const castTargetYear =
        item.date && item.date.length >= 4 ? Number.parseInt(item.date.slice(0, 4), 10) : NaN;
      const castRelYears = extractReleaseYears(releaseTitle);
      const castYearWithin1 =
        !Number.isNaN(castTargetYear) && castRelYears.some((y) => Math.abs(y - castTargetYear) <= 1);
      if (studioMatched && femaleFullHits >= 2 && castYearWithin1) {
        return 76;
      }
      return Math.min(score, 15);
    }

    // Extra leading title word guard (blocks "Debt Beyond Limits", "Ass Stretched Beyond Limits")
    if (baseWords.length <= 3 && !expectedVol && phraseIdx > 0 && !studioMatched && femaleFullHits === 0) {
      const prevToken = relTokens[phraseIdx - 1];
      const allowedPrev =
        ALLOWED_MOVIE_LEADING_WORDS.has(prevToken) ||
        studioWordTokens.has(prevToken) ||
        /\d/.test(prevToken);
      if (!allowedPrev) {
        return Math.min(score, 20);
      }
    }

    // Year mismatch guard
    const targetYear =
      item.date && item.date.length >= 4 ? Number.parseInt(item.date.slice(0, 4), 10) : NaN;
    const relYears = extractReleaseYears(releaseTitle);
    const yearWithin1 =
      !Number.isNaN(targetYear) && relYears.some((y) => Math.abs(y - targetYear) <= 1);
    if (
      !Number.isNaN(targetYear) &&
      relYears.length > 0 &&
      !yearWithin1 &&
      !studioMatched &&
      femaleFullHits === 0
    ) {
      return Math.min(score, 15);
    }

    // Adult-context guard for unscoped indexers (e.g. Easynews movies)
    if (opts.requireAdultContext) {
      const hasAdultSignal =
        ADULT_SIGNAL_REGEX.test(item.title) ||
        ADULT_SIGNAL_REGEX.test(releaseTitle) ||
        studioMatched ||
        femaleFullHits > 0;
      if (!hasAdultSignal) {
        return Math.min(score, 20);
      }
    }

    const movieScore =
      (baseRatio >= 0.99 ? 72 : 62) +
      (expectedVol ? 10 : 0) +
      (studioMatched ? 12 : 0) +
      (femaleFullHits > 0 ? 10 : 0) +
      (yearWithin1 ? 6 : 0) +
      (/\bxxx\b/i.test(releaseTitle) ? 4 : 0);

    return Math.min(100, movieScore);
  }

  // ---- SCENE & JAV STRICT MATCHING ----
  let dateMatched = false;
  if (item.date && item.date.length >= 10) {
    const targetMs = Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`);
    const targetYear = Number.parseInt(item.date.slice(0, 4), 10);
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
      } else if (diffDays <= 10) {
        score += 10;
        dateMatched = true;
      } else {
        // Explicit wrong release date (> 10 days off)
        if (hasVeryStrongTitleMatch && femaleFullHits > 0 && diffDays <= 90) {
          score -= 15;
        } else {
          return Math.min(Math.max(0, score), 15);
        }
      }
    } else if (!Number.isNaN(targetYear)) {
      const relYears = extractReleaseYears(releaseTitle);
      if (relYears.includes(targetYear)) {
        score += 8;
      } else if (relYears.length > 0 && !hasStrongTitleMatch) {
        const minYearDiff = Math.min(...relYears.map((y) => Math.abs(y - targetYear)));
        if (minYearDiff >= 2) {
          return Math.min(Math.max(0, score), 20);
        }
        score -= 20;
      }
    }
  }

  // Cross-studio prefix conflict guard (e.g. FamilyScrew / AdultTime / BellesaBlindDate for another studio)
  if (item.kind === 'scene' && item.site?.name && !studioMatched && !networkMatched) {
    const prefix = extractStudioPrefix(releaseTitle);
    if (prefix) {
      const prefixMatchesPerformer = item.performers.some((p) => {
        const names = [p.creditedAs, p.name, ...(p.aliases || [])].filter(
          (n): n is string => Boolean(n && n.trim().length >= 3)
        );
        return names.some((n) => {
          const nc = compactAlphaNum(n);
          return nc.length >= 4 && (prefix === nc || nc.includes(prefix) || prefix.includes(nc));
        });
      });
      if (!prefixMatchesPerformer && !hasStrongTitleMatch) {
        return Math.min(Math.max(0, score), 15);
      }
    }
  }

  // Mandatory scene identity anchor (must match a female performer OR strong title)
  if (item.kind === 'scene') {
    const hasKnownFemaleCast = item.performers.some(
      (p) => isFemale(p.gender) || !p.gender
    );
    if (hasKnownFemaleCast && femaleHits === 0 && !hasStrongTitleMatch) {
      return Math.min(Math.max(0, score), 15);
    }
    if (item.site?.name && !studioMatched && !networkMatched && !hasStrongTitleMatch) {
      score = Math.min(score, 35);
    }
    if (
      femaleFullHits === 0 &&
      femaleSingleHits > 0 &&
      !studioMatched &&
      !networkMatched &&
      !hasStrongTitleMatch
    ) {
      score = Math.min(score, 35);
    }
    // Indie/niche exact-title boost when full female performer + strong title both match
    if (femaleFullHits > 0 && hasStrongTitleMatch && score < 58) {
      score = 58;
    }
  }

  // Keep slight bonus signal when female + date match without capping valid studio+date+performer hits
  if (femaleFullHits > 0 && dateMatched && score < 40 && (studioMatched || networkMatched || hasStrongTitleMatch)) {
    score = 40;
  }

  return Math.max(0, Math.min(100, score));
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

function providerRank(item: IndexerResult, includeUncachedFallback = false): number {
  if (item.fromMyCloud) return 5; // Already finished in user's personal TorBox Pro cloud #0
  if (item.protocol === 'usenet' && item.cached) return 4; // TorBox Pro Usenet Cached #1
  if (item.protocol === 'torrent' && item.cached) return 3.5; // TorBox Torrent Cached #2
  if (item.protocol === 'easynews') return 3; // Easynews (LAX) #3
  if (includeUncachedFallback) {
    if (item.protocol === 'usenet') return 2.5; // Uncached NZB leads in Cache & Play (~30-90s)
    if (item.protocol === 'torrent') return 1.5; // Uncached seeded torrent fallback
    return 1;
  }
  if (item.protocol === 'torrent') return 2; // Real-Debrid / TorBox torrent #4
  return 1;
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

  // Deduplicate per provider/protocol, always preferring My Cloud / cached copies
  const seen = new Map<string, IndexerResult>();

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
    const candidate: IndexerResult = {
      ...item,
      isCompilation: Boolean(item.isCompilation || item.sizeBytes > 12 * 1024 ** 3),
    };
    const existing = seen.get(dedupeKey);
    if (
      !existing ||
      providerRank(candidate, opts.includeUncachedFallback) >
        providerRank(existing, opts.includeUncachedFallback)
    ) {
      seen.set(dedupeKey, candidate);
    }
  }

  const allValues = Array.from(seen.values());
  const cloudTitleKeys = new Set<string>();
  for (const r of allValues) {
    if (r.fromMyCloud) {
      const tKey = cleanToken(r.title);
      if (tKey.length >= 6) cloudTitleKeys.add(`${r.protocol}:${tKey}`);
    }
  }
  const filtered = allValues.filter((r) => {
    if (r.fromMyCloud) return true;
    const tKey = cleanToken(r.title);
    if (tKey.length >= 6 && cloudTitleKeys.has(`${r.protocol}:${tKey}`)) return false;
    return true;
  });

  return filtered.sort((a, b) => {
    // 1. Keep compilations at the very bottom as a last-resort fallback
    const compDiff = Number(Boolean(a.isCompilation)) - Number(Boolean(b.isCompilation));
    if (compDiff !== 0) return compDiff;

    // 2. Match Confidence Tier: Exact Match (>= 75) ALWAYS ahead of Verified Match (55-74)
    const aConf = a.matchScore >= EXACT_MATCH_SCORE ? 2 : 1;
    const bConf = b.matchScore >= EXACT_MATCH_SCORE ? 2 : 1;
    if (aConf !== bConf) return bConf - aConf;

    // 3. Within the same confidence tier: My Cloud -> TorBox Usenet -> TorBox Torrent -> Easynews LAX -> RD
    const provDiff =
      providerRank(b, opts.includeUncachedFallback) -
      providerRank(a, opts.includeUncachedFallback);
    if (provDiff !== 0) return provDiff;

    // 4. Single-file releases ahead of split-scene packs
    const splitDiff = Number(Boolean(a.isSplitScenes)) - Number(Boolean(b.isSplitScenes));
    if (splitDiff !== 0) return splitDiff;

    // 5. Match score bucket (buckets of 10 points)
    const scoreTierDiff = Math.floor(b.matchScore / 10) - Math.floor(a.matchScore / 10);
    if (scoreTierDiff !== 0) return scoreTierDiff;

    // 6. Strongly prefer fast-seek .mp4 over .mkv (critical for instant iPad scrubbing)
    const aMp4 = a.container === 'mp4' ? 2 : a.container === 'mkv' ? 0 : 1;
    const bMp4 = b.container === 'mp4' ? 2 : b.container === 'mkv' ? 0 : 1;
    if (aMp4 !== bMp4) return bMp4 - aMp4;

    // 7. Resolution: 1080p first for fast iPad scrubbing, then 4K, 720p, SD
    const resDiff = IPAD_RES_PREFERENCE[b.resolution] - IPAD_RES_PREFERENCE[a.resolution];
    if (resDiff !== 0) return resDiff;

    // 8. Prefer H.264 for widest iPad hardware-decoding compatibility & fastest scrubbing
    const aH264 = a.codec === 'H.264' ? 1 : 0;
    const bH264 = b.codec === 'H.264' ? 1 : 0;
    if (aH264 !== bH264) return bH264 - aH264;

    // 9. Prefer balanced 1.0-3.5 GB sweet spot for 1080p
    const aSweet = is1080pSweetSpot(a) ? 1 : 0;
    const bSweet = is1080pSweetSpot(b) ? 1 : 0;
    if (aSweet !== bSweet) return bSweet - aSweet;

    return b.sizeBytes - a.sizeBytes;
  });
}

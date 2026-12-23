import type { ContentFilter } from '../types/config';
import type {
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';

const BLOCKED_KEYWORDS_REGEX =
  /\b(gay|gay\s*porn|homosexual|bareback|twink|twinks|yaoi|bara|trans|transgender|shemale|shemales|ladyboy|ladyboys|tgirl|t-girl|femboy|femboys|sissy|tranny|mtf|ftm|solo\s*male|male\s*solo|male\s*masturbation|bussy|transangels|transsensual|grooby|men\.com|sean\s*cody|bel\s*ami|helix\s*studios|corbin\s*fisher|next\s*door\s*studios|cockyboys|falcon\s*studios|lucas\s*entertainment|raging\s*stallion|active\s*duty|chaosmen|fratx|timtales|sketchysex|shemale\s*yum|ts\s*seduction|ts\s*factor|transfixed\s*ts)\b/i;

export const YOUTH_CROSSOVER_BLOCK_REGEX =
  /\b(teen|teens|teenager|teenage|18\+|19\+|18yo|19yo|barely\s*legal|barely\s*18|just\s*18|just\s*turned\s*18|sweet\s*18|college|coed|co-?ed|schoolgirl|school\s*girl|sorority|dorm|campus|fresh\s*out\s*of\s*high\s*school|high\s*school|naughty\s*student|student|virgin|babysitter|step-?daughter|daughter|lil\s*sis|little\s*sis(?:ter)?|cheerleader|prom|young\s*(?:girl|girls|babe|babes|chick|chicks|woman|women|lady|ladies|slut|sluts|whore|whores|teen|teens|bitch|bitches|blonde|brunette|redhead|pussy|tits|body|tight)|18\s*year|19\s*year)\b/i;

export const STRICT_MATURE_TAG_REGEX =
  /\b(mature|milf|milfs|cougar|cougars|older\s*wom[ae]n|older\s*lad(y|ies)|mom|moms|mommy|mother|mothers|housewife|housewives|granny|grannies|gilf|grandma|grandmas|30\+|40\+|50\+|60\+|aunt|stepmom|step-?mom|wife|wives|over\s*40|over\s*50|over\s*60|mature\s*nl|mature\s*xxx|busty|bbw|plump|voluptuous|natural\s*tits|big\s*naturals?|big\s*tits|big\s*boobs|huge\s*boobs|giant\s*boobs|jugs|stacked|curvy)\b/i;

export function hasBlockedYouthTag(text: string): boolean {
  return YOUTH_CROSSOVER_BLOCK_REGEX.test(text);
}

/**
 * Returns true only when text matches our strict allowed Mature/MILF/Granny/Busty/BBW/Naturals/Voluptuous
 * tags and contains zero blocked youth/young/college/teen crossover tags.
 */
export function hasStrictAllowedTag(text: string): boolean {
  if (YOUTH_CROSSOVER_BLOCK_REGEX.test(text)) return false;
  return STRICT_MATURE_TAG_REGEX.test(text);
}

// Hard-blocked even for favorites (cartoon/AI/teen/extreme)
const HARD_BLOCKED_REGEX =
  /\b(cartoon|hentai|3d\s*porn|3d\s*animation|cgi|sfm|ai\s*generated|animated|watersports|golden\s*shower|piss|pissing|pee|peeing|scat|vomit|puke|torture|pain|blood|guro|teen|teens|teenager|barely\s*legal|18yo|18\s*year\s*old|19yo|19\s*year\s*old|schoolgirl|high\s*school|babysitter)\b/i;

// Soft niche blocks (relaxed on Favorite Performers so their niche/fetish/indie scenes show up)
const SOFT_NICHE_BLOCK_REGEX =
  /\b(bdsm|bondage|femdom|domination|cbt|whipping|shibari|hogtie|tied\s*up|gagged|foot\s*fetish|footjob|feet\s*fetish|toe\s*sucking|pregnant|pregnancy|lactation|lactating|breast\s*milk)\b/i;

const SOLO_ONLY_REGEX = /\b(solo|solo\s*female|female\s*solo|masturbation|self\s*pleasure)\b/i;

const BOOSTED_TASTE_PATTERNS: Array<{ regex: RegExp; weight: number }> = [
  { regex: /\b(milf|mature|cougar|gilf|mom|stepmom)\b/i, weight: 20 },
  { regex: /\b(natural\s*tits|busty|curvy|big\s*tits|big\s*natural|voluptuous)\b/i, weight: 15 },
  { regex: /\b(blonde|blond|redhead|ginger)\b/i, weight: 12 },
  { regex: /\b(group|group\s*sex|dp|double\s*penetration|threesome|foursome|gangbang|orgy)\b/i, weight: 15 },
];

export interface MediaFilterOptions {
  minDurationSeconds?: number;
  minYear?: number;
  /** When true (scene stars a Favorite Performer), allows any runtime, Solo, and soft niche tags (BDSM/Feet/Fetish). */
  isFavoritePerformer?: boolean;
}

export function isFemaleGender(gender?: string): boolean {
  if (!gender) return false;
  const g = gender.trim().toUpperCase();
  return g === 'FEMALE' || g === 'F' || g === 'WOMAN';
}

function isMaleGender(gender?: string): boolean {
  if (!gender) return false;
  const g = gender.trim().toUpperCase();
  return g === 'MALE' || g === 'M' || g === 'MAN';
}

function isTransOrNonBinaryGender(gender?: string): boolean {
  if (!gender) return false;
  const g = gender.trim().toUpperCase();
  return (
    g.includes('TRANS') ||
    g.includes('NON_BINARY') ||
    g.includes('NON-BINARY') ||
    g.includes('INTERSEX') ||
    g === 'TS' ||
    g === 'NB'
  );
}

export function isAllowedPerformer(
  performer: NormalizedPerformer,
  filter: ContentFilter
): boolean {
  if (filter === 'all') return true;

  if (performer.gender) {
    if (!isFemaleGender(performer.gender)) return false;
    if (isTransOrNonBinaryGender(performer.gender)) return false;
  }

  const text = [performer.name, performer.bio, ...(performer.aliases || [])]
    .filter(Boolean)
    .join(' ');
  if (BLOCKED_KEYWORDS_REGEX.test(text)) return false;

  return true;
}

export function isAllowedStudio(site: NormalizedSite, filter: ContentFilter): boolean {
  if (filter === 'all') return true;
  const text = [site.name, site.network, site.description].filter(Boolean).join(' ');
  if (BLOCKED_KEYWORDS_REGEX.test(text)) return false;
  if (HARD_BLOCKED_REGEX.test(text) || YOUTH_CROSSOVER_BLOCK_REGEX.test(text) || SOFT_NICHE_BLOCK_REGEX.test(text)) return false;
  return true;
}

export function isAllowedMediaItem(
  item: NormalizedMediaItem,
  filter: ContentFilter,
  opts: MediaFilterOptions = {}
): boolean {
  // Enforce 2012+ HD era floor everywhere
  const minYear = opts.minYear ?? 2012;
  if (minYear > 0 && item.date && item.date.length >= 4) {
    const year = Number.parseInt(item.date.slice(0, 4), 10);
    if (!Number.isNaN(year) && year < minYear) return false;
  }

  // Allow any runtime (even 5-14 min niche clips) for Favorite Performers
  if (!opts.isFavoritePerformer && opts.minDurationSeconds && item.durationSeconds && item.durationSeconds > 0) {
    if (item.durationSeconds < opts.minDurationSeconds) return false;
  }

  if (filter === 'all') return true;

  const text = [item.title, item.site?.name, item.site?.network, ...item.tags]
    .filter(Boolean)
    .join(' ');

  if (BLOCKED_KEYWORDS_REGEX.test(text)) return false;
  if (YOUTH_CROSSOVER_BLOCK_REGEX.test(text)) return false;

  if (!opts.isFavoritePerformer) {
    if (HARD_BLOCKED_REGEX.test(text) || SOFT_NICHE_BLOCK_REGEX.test(text)) return false;
    // Reject solo / masturbation-only scenes on general non-favorite feeds
    const tagText = item.tags.join(' ');
    if (SOLO_ONLY_REGEX.test(tagText) || SOLO_ONLY_REGEX.test(item.title)) {
      return false;
    }
  } else {
    // Even on Favorite Performers, keep hard blocks (cartoon/AI/teen/extreme)
    if (HARD_BLOCKED_REGEX.test(text)) return false;
  }

  if (item.performers.length > 0) {
    // Reject if any performer is trans / non-binary / intersex
    for (const p of item.performers) {
      if (isTransOrNonBinaryGender(p.gender)) return false;
    }

    const knownGenders = item.performers.filter((p) => Boolean(p.gender));
    if (knownGenders.length > 0) {
      const hasFemale = knownGenders.some((p) => isFemaleGender(p.gender));
      const allMale = knownGenders.every((p) => isMaleGender(p.gender));
      if (!hasFemale || allMale) return false;
    }
  }

  return true;
}

/**
 * Computes a preference boost score for Discovery & Recommendations
 * favoring MILF/Mature/Cougar, Natural/Curvy/Busty, Blonde/Redhead, and Group/DP.
 */
export function tasteBoostScore(item: NormalizedMediaItem): number {
  const haystack = [item.title, item.site?.name, ...item.tags].filter(Boolean).join(' ');
  let boost = 0;
  for (const { regex, weight } of BOOSTED_TASTE_PATTERNS) {
    if (regex.test(haystack)) boost += weight;
  }
  return boost;
}

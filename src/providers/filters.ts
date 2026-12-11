import type { ContentFilter } from '../types/config';
import type {
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';

const BLOCKED_KEYWORDS_REGEX =
  /\b(gay|gay\s*porn|homosexual|bareback|twink|twinks|yaoi|bara|trans|transgender|shemale|shemales|ladyboy|ladyboys|tgirl|t-girl|femboy|femboys|sissy|tranny|mtf|ftm|solo\s*male|male\s*solo|male\s*masturbation|bussy|transangels|transsensual|grooby|men\.com|sean\s*cody|bel\s*ami|helix\s*studios|corbin\s*fisher|next\s*door\s*studios|cockyboys|falcon\s*studios|lucas\s*entertainment|raging\s*stallion|active\s*duty|chaosmen|fratx|timtales|sketchysex|shemale\s*yum|ts\s*seduction|ts\s*factor|transfixed\s*ts)\b/i;

function isFemaleGender(gender?: string): boolean {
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
  return !BLOCKED_KEYWORDS_REGEX.test(text);
}

export function isAllowedMediaItem(
  item: NormalizedMediaItem,
  filter: ContentFilter
): boolean {
  if (filter === 'all') return true;

  // Reject any scene whose studio, title, or tags match blocked gay/trans terms
  const text = [item.title, item.site?.name, item.site?.network, ...item.tags]
    .filter(Boolean)
    .join(' ');
  if (BLOCKED_KEYWORDS_REGEX.test(text)) return false;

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

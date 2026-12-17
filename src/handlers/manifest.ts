import type { ResolvedConfig } from '../types/config';
import type { CatalogDefinition, Manifest } from '../types/stremio';

const SCENE_FILTERS = [
  'Trending',
  'Popular',
  'Latest',
  'Vixen',
  'Blacked',
  'Blacked Raw',
  'Tushy',
  'Deeper',
  'Slayed',
  'Brazzers',
  'Naughty America',
  'Reality Kings',
  'Bang Bros',
  'Evil Angel',
  'Jules Jordan',
  'Mofos',
  'Digital Playground',
  'Twistys',
  'Nubile Films',
  'TeamSkeet',
  'Wicked',
  'Sweet Sinner',
  'Pure Taboo',
];

const POPULAR_TAGS = [
  'MILF',
  'Mature',
  'Cougar',
  'Stepmom',
  'Hotwife',
  'Cuckold',
  'Swingers',
  'Big Tits',
  'Natural Tits',
  'Busty',
  'Big Ass',
  'Curvy',
  'PAWG',
  'BBW',
  'Brunette',
  'Blonde',
  'Redhead',
  'Latina',
  'Asian',
  'Ebony',
  'European',
  'British',
  'POV',
  'Amateur',
  'Homemade',
  'Anal',
  'Creampie',
  'Double Penetration',
  'Threesome',
  'Foursome',
  'Group Sex',
  'Orgy',
  'Lesbian',
  'Interracial',
  'Deepthroat',
  'Squirt',
  'Oil',
  'Massage',
  'Roleplay',
  'Teacher',
  'Secretary',
  'Office',
  'Lingerie',
  'Stockings',
  'Pantyhose',
  'High Heels',
  'Outdoor',
  'Public',
];

const MOVIE_DISCOVER_FILTERS = [
  'Mature',
  'MILF',
  'Cougar',
  'Granny',
  'Older Woman',
  'Mom',
  'Housewife',
  'Big Tits',
  'Natural Tits',
  'Busty',
  'BBW',
  'Curvy',
  'Hairy',
  'Lingerie',
  'Stockings',
  'Anal',
  'Threesome',
  'Lesbian',
  'Interracial',
  'Studio: Score',
  'Studio: Mature NL',
  'Studio: Mature XXX',
  'Studio: Older Women',
  'Studio: Lacey Starr',
  'Studio: Porn Mega Load',
];

export function buildManifest(config: ResolvedConfig): Manifest {
  const catalogs: CatalogDefinition[] = [];
  const hasFavs = config.catalogs.includes('favorites');
  const hasScenes = config.catalogs.includes('scenes');
  const hasMovies = config.catalogs.includes('movies') || hasScenes;

  // 1. Top Scene rows (wide 16:9 under Discover -> Series) + Favorite Performers right under Endless Shuffle
  if (hasFavs) {
    catalogs.push(
      {
        type: 'series',
        id: 'stash-endless-shuffle',
        name: 'Endless Scenes',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'series',
        id: 'stash-fav-performers',
        name: 'My Favorite Performers',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'series',
        id: 'stash-niche-indie',
        name: 'Niche & Indie Scenes',
        extra: [{ name: 'skip', isRequired: false }],
      }
    );
  }

  // 2. Curated Full Movies Hub (portrait 2:3 DVD covers under Discover -> Movies)
  if (hasMovies) {
    catalogs.push(
      {
        type: 'movie',
        id: 'tpdb-movies',
        name: 'Endless Full Movies',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'tpdb-movies-latest',
        name: 'Latest from My 6 Studios',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'tpdb-movies-tags',
        name: 'Tag-Matched Movies',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'tpdb-movies-throwbacks',
        name: 'Throwback Movies (2008–2018)',
        extra: [{ name: 'skip', isRequired: false }],
      }
    );
  }

  // 3. Remaining streamlined Scene rows + Recently Watched + Favorite Studios at bottom of Home
  if (hasFavs) {
    catalogs.push(
      {
        type: 'series',
        id: 'stash-performer-spotlight',
        name: 'Performer Spotlight',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'series',
        id: 'stash-hidden-gems',
        name: 'Hidden Gems',
        extra: [{ name: 'skip', isRequired: false }],
      }
    );
  }

  if (hasScenes) {
    catalogs.push({
      type: 'series',
      id: 'stash-throwbacks',
      name: 'Throwback Scenes (2012–2021)',
      extra: [{ name: 'skip', isRequired: false }],
    });
  }

  if (hasFavs) {
    catalogs.push(
      {
        type: 'series',
        id: 'stash-recent-watched',
        name: 'Recently Watched',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'series',
        id: 'stash-fav-studios',
        name: 'My Favorite Studios',
        extra: [{ name: 'skip', isRequired: false }],
      }
    );
  }

  // 4. Discover-only catalogs (isRequired: true so they don't clutter Home)
  if (hasMovies) {
    catalogs.push({
      type: 'movie',
      id: 'tpdb-movies-discover',
      name: 'Discover Full Movies',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'genre', isRequired: true, options: MOVIE_DISCOVER_FILTERS },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (hasScenes) {
    catalogs.push(
      {
        type: 'series',
        id: 'tpdb-scenes',
        name: 'Adult Scenes',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'genre', isRequired: true, options: SCENE_FILTERS },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'series',
        id: 'stash-tags',
        name: 'Discover Scenes by Tag',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'genre', isRequired: true, options: POPULAR_TAGS },
          { name: 'skip', isRequired: false },
        ],
      }
    );
  }

  if (config.catalogs.includes('studios')) {
    catalogs.push({
      type: 'series',
      id: 'tpdb-studios',
      name: 'Adult Studios',
      extra: [
        { name: 'search', isRequired: true },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (config.catalogs.includes('performers')) {
    catalogs.push({
      type: 'series',
      id: 'tpdb-performers',
      name: 'Adult Performers',
      extra: [
        { name: 'search', isRequired: true },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (config.catalogs.includes('jav')) {
    catalogs.push({
      type: 'series',
      id: 'tpdb-jav',
      name: 'JAV',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  return {
    id: 'com.nuvio.adult.addon',
    version: '2.2.0',
    name: config.addonName,
    description:
      'Personal streaming library with wide 16:9 Scenes (Series), portrait 2:3 Mature Full Movies (Movies), StashDB Favorites sync, and instant TorBox/Easynews LAX/Real-Debrid playback.',
    types: ['movie', 'series'],
    idPrefixes: ['tpdb:', 'stash:', 'tmdb:', 'nzb:'],
    resources: [
      'catalog',
      {
        name: 'meta',
        types: ['movie', 'series'],
        idPrefixes: ['tpdb:', 'stash:', 'tmdb:', 'nzb:'],
      },
      {
        name: 'stream',
        types: ['movie', 'series'],
        idPrefixes: ['tpdb:', 'stash:', 'tmdb:', 'nzb:'],
      },
    ],
    catalogs,
    behaviorHints: {
      adult: true,
      configurable: true,
    },
  };
}

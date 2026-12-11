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
  'Big Tits',
  'Natural Tits',
  'Busty',
  'Brunette',
  'Blonde',
  'Redhead',
  'Petite',
  'Curvy',
  'Latina',
  'Asian',
  'Ebony',
  'POV',
  'Amateur',
  'Homemade',
  'Anal',
  'Creampie',
  'Threesome',
  'Lesbian',
  'Interracial',
  'Massage',
  'Office',
  'Lingerie',
  'Stockings',
  'Public',
  'Casting',
];

const FAVORITE_SCENE_FILTERS = [
  'All Favorites',
  'Favorite Performers',
  'Favorite Studios',
  'Trending',
  'MILF',
  'Mature',
  'Cougar',
  'Stepmom',
  'Big Tits',
  'POV',
  'Anal',
  'Creampie',
  'Threesome',
  'Amateur',
];

export function buildManifest(config: ResolvedConfig): Manifest {
  const catalogs: CatalogDefinition[] = [];

  if (config.catalogs.includes('favorites')) {
    catalogs.push(
      {
        type: 'movie',
        id: 'stash-fav-scenes',
        name: 'Latest from My Favorites',
        extra: [
          { name: 'genre', isRequired: false, options: FAVORITE_SCENE_FILTERS },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'series',
        id: 'stash-fav-performers',
        name: 'My Favorite Performers',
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

  if (config.catalogs.includes('scenes')) {
    catalogs.push(
      {
        type: 'movie',
        id: 'tpdb-scenes',
        name: 'Adult Scenes',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'genre', isRequired: false, options: SCENE_FILTERS },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-tags',
        name: 'Discover by Tag',
        extra: [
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
        { name: 'search', isRequired: false },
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
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (config.catalogs.includes('movies')) {
    catalogs.push({
      type: 'movie',
      id: 'tpdb-movies',
      name: 'Adult Movies',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (config.catalogs.includes('jav')) {
    catalogs.push({
      type: 'movie',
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
    version: '1.2.1',
    name: config.addonName,
    description:
      'Adults-only Nuvio & Stremio addon with StashDB Favorites sync, TMDB/NZBFinder Adult Movies, Studio/Performer catalogs, and TorBox/Real-Debrid streaming.',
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

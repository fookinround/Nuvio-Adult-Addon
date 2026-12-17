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
        id: 'stash-endless-shuffle',
        name: 'Endless Shuffle',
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
        id: 'stash-fav-studios',
        name: 'My Favorite Studios',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-recent-watched',
        name: 'Recently Watched',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-niche-indie',
        name: 'Niche & Indie Favorites',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-recommended',
        name: 'Recommended For You',
        extra: [{ name: 'skip', isRequired: false }],
      },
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
        type: 'movie',
        id: 'stash-performer-spotlight',
        name: 'Performer Spotlight',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-hidden-gems',
        name: 'Hidden Gems',
        extra: [{ name: 'skip', isRequired: false }],
      }
    );
  }

  if (config.catalogs.includes('scenes')) {
    catalogs.push(
      {
        type: 'movie',
        id: 'stash-popular-scenes',
        name: 'Most Popular Favorites',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-niche-spotlight',
        name: 'Spotlight Niche',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-row-milf',
        name: 'MILF & Mature',
        extra: [
          { name: 'genre', isRequired: false, options: ['MILF', 'Mature', 'Cougar', 'Stepmom', 'GILF'] },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-row-busty',
        name: 'Busty & Curvy',
        extra: [
          { name: 'genre', isRequired: false, options: ['Big Tits', 'Natural Tits', 'Busty', 'Curvy'] },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-row-anal',
        name: 'Anal & Creampie',
        extra: [
          { name: 'genre', isRequired: false, options: ['Anal', 'Creampie', 'Double Penetration', 'Group Sex'] },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-row-lesbian',
        name: 'Threesomes & Group',
        extra: [
          { name: 'genre', isRequired: false, options: ['Threesome', 'Group Sex', 'Foursome', 'Lesbian'] },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-throwbacks',
        name: 'Throwback Gems (2012–2021)',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'stash-long-scenes',
        name: 'Long Scenes (40+ Min)',
        extra: [{ name: 'skip', isRequired: false }],
      },
      {
        type: 'movie',
        id: 'tpdb-movies',
        name: 'Full Movies',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'tpdb-scenes',
        name: 'Adult Scenes',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'genre', isRequired: true, options: SCENE_FILTERS },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'movie',
        id: 'stash-tags',
        name: 'Discover by Tag',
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
        { name: 'search', isRequired: true },
        { name: 'skip', isRequired: false },
      ],
    });
  }

  if (config.catalogs.includes('movies') && !config.catalogs.includes('scenes')) {
    catalogs.push({
      type: 'movie',
      id: 'tpdb-movies',
      name: 'Full Movies',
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
    version: '2.1.0',
    name: config.addonName,
    description:
      'Personal streaming library with StashDB Favorites sync, tag-based recommendations, watch history, and instant Easynews/TorBox/Real-Debrid playback.',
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

import { describe, expect, it } from 'vitest';
import type { NormalizedMediaItem } from '../src/types/metadata';
import {
  buildMovieHarvestSources,
  FAVORITE_MOVIE_STUDIOS,
  isFullMovieCandidate,
  isMatureFullMovie,
} from '../src/utils/moviesLibrary';
import { emptyTasteProfile } from '../src/utils/profile';

function makeMovie(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'm1',
    source: 'tpdb',
    kind: 'movie',
    title: 'Mature Maneaters',
    date: '2024-05-01',
    performers: [],
    tags: [],
    ...overrides,
  };
}

describe('isMatureFullMovie', () => {
  it('allows mature/MILF movies from Score and other studios', () => {
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'MILF Jugs 8',
          site: { id: '6485', source: 'tpdb', name: 'Score' },
          tags: ['Big Tits', 'MILF (30+)'],
        })
      )
    ).toBe(true);
  });

  it('allows movies from inherently mature favorite studios (Mature NL, Older Women, Mature XXX, Lacey Starr)', () => {
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'Backyard Fun 2',
          site: { id: '6100', source: 'tpdb', name: 'Mature NL' },
        })
      )
    ).toBe(true);
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'Afternoon Delight',
          site: { id: '4532', source: 'tpdb', name: 'Older Women' },
        })
      )
    ).toBe(true);
  });

  it('allows Busty/BBW/Naturals/Voluptuous movies while strictly rejecting teen/young/college titles', () => {
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'Scoreland 18+ College Coeds',
          site: { id: '6485', source: 'tpdb', name: 'Score' },
          tags: ['Big Tits', 'College'],
        })
      )
    ).toBe(false);
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'Plump Desires 3',
          site: { id: '6485', source: 'tpdb', name: 'Score' },
          tags: ['BBW', 'Natural Tits'],
        })
      )
    ).toBe(true);
    expect(
      isMatureFullMovie(
        makeMovie({
          title: 'Random Office Party',
          site: { id: '9999', source: 'tpdb', name: 'Other Studio' },
          tags: ['Office'],
        })
      )
    ).toBe(false);
  });
});

describe('buildMovieHarvestSources', () => {
  it('includes all 6 favorite studios and keeps mature/busty scene tags while skipping teen', () => {
    const profile = emptyTasteProfile();
    profile.tagWeights = {
      'Big Natural Tits': 10,
      'MILF': 8,
      'Stockings': 6,
      'Teen': 5, // must be skipped
    };
    const sources = buildMovieHarvestSources(profile);
    expect(sources.slice(0, 6).map((s) => s.siteId)).toEqual(
      FAVORITE_MOVIE_STUDIOS.map((s) => s.numericId)
    );
    const queries = sources.filter((s) => s.q).map((s) => s.q);
    expect(queries).toContain('big natural tits');
    expect(queries).toContain('milf');
    expect(queries).toContain('mature stockings');
    expect(queries.some((q) => q?.includes('teen'))).toBe(false);
  });
});

describe('isFullMovieCandidate', () => {
  it('rejects single-scene clips and small files under 0.8 GB', () => {
    expect(
      isFullMovieCandidate({
        title: 'MILF Jugs 8 Scene 2 1080p',
        indexer: 'Easynews',
        protocol: 'easynews',
        resolution: '1080p',
        sizeBytes: 2 * 1024 ** 3,
        matchScore: 80,
      })
    ).toBe(false);
    expect(
      isFullMovieCandidate({
        title: 'MILF Jugs 8 1080p',
        indexer: 'Easynews',
        protocol: 'easynews',
        resolution: '1080p',
        sizeBytes: 600 * 1024 ** 2,
        matchScore: 80,
      })
    ).toBe(false);
    expect(
      isFullMovieCandidate({
        title: 'MILF Jugs 8 720p',
        indexer: 'Easynews',
        protocol: 'easynews',
        resolution: '720p',
        sizeBytes: 900 * 1024 ** 2,
        matchScore: 80,
      })
    ).toBe(true);
  });
});

import { dedupeMediaItems } from '../src/providers/metadata';

describe('dedupeMediaItems (StashDB + ThePornDB cross-provider)', () => {
  it('collapses identical scenes from StashDB and ThePornDB into a single entry', () => {
    const items: NormalizedMediaItem[] = [
      {
        id: 'tpdb-1',
        source: 'tpdb',
        kind: 'scene',
        title: 'Mature MILF Afternoon Fun',
        date: '2025-04-01',
        performers: [{ id: '1', source: 'tpdb', name: 'Camilla Creampie', gender: 'FEMALE' }],
        tags: ['MILF'],
      },
      {
        id: 'stash-1',
        source: 'stash',
        kind: 'scene',
        title: 'Mature MILF Afternoon Fun!',
        date: '2025-04-01',
        performers: [{ id: '2', source: 'stash', name: 'Camilla Creampie', gender: 'FEMALE' }],
        tags: ['MILF'],
      },
      {
        id: 'stash-2',
        source: 'stash',
        kind: 'scene',
        title: 'Different Scene Title',
        date: '2025-04-02',
        performers: [],
        tags: ['Mature'],
      },
    ];
    const deduped = dedupeMediaItems(items);
    expect(deduped).toHaveLength(2);
    expect(deduped.map((d) => d.id)).toEqual(['tpdb-1', 'stash-2']);
  });
});

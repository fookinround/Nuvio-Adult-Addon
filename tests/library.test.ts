import { describe, expect, it } from 'vitest';
import {
  advanceHarvestCursor,
  emptyVerifiedLibrary,
  recordMatchesTagGroup,
  selectEndlessShuffleFromLibrary,
  selectLongScenesFromLibrary,
  selectRecommendedFromLibrary,
  selectTagFromLibrary,
  selectThrowbacksFromLibrary,
  type VerifiedSceneRecord,
} from '../src/utils/library';
import { emptyTasteProfile } from '../src/utils/profile';

function makeRecord(overrides: Partial<VerifiedSceneRecord> & { id: string }): VerifiedSceneRecord {
  return {
    rawId: overrides.id.replace('stash:scene:', ''),
    preview: {
      id: overrides.id,
      type: 'movie',
      name: `Scene ${overrides.id}`,
      posterShape: 'landscape',
    },
    studioId: 'st-1',
    studioName: 'Mom Swap',
    performerIds: [`p-${overrides.id}`],
    performerNames: [`Performer ${overrides.id}`],
    tags: ['milf', 'big tits'],
    date: '2025-05-01',
    durationSeconds: 1800,
    popularityScore: 50,
    streamSource: 'easynews',
    verifiedAt: Date.now(),
    ...overrides,
  };
}

describe('KV Verified Playable Library selectors & cursor', () => {
  it('advances harvest cursor across pages, sort modes, and favorite modes', () => {
    expect(advanceHarvestCursor({ page: 1, sort: 'POPULARITY', favorites: 'ALL' }, false)).toEqual({
      page: 2,
      sort: 'POPULARITY',
      favorites: 'ALL',
    });
    expect(advanceHarvestCursor({ page: 20, sort: 'POPULARITY', favorites: 'ALL' }, false)).toEqual({
      page: 1,
      sort: 'DATE',
      favorites: 'ALL',
    });
    expect(advanceHarvestCursor({ page: 3, sort: 'DATE', favorites: 'ALL' }, true)).toEqual({
      page: 1,
      sort: 'POPULARITY',
      favorites: 'PERFORMER',
    });
  });

  it('supports duplicate-free endless shuffle pagination and excludes watched scenes', () => {
    const lib = emptyVerifiedLibrary();
    lib.scenes = Array.from({ length: 60 }, (_, i) => makeRecord({ id: `stash:scene:s-${i}` }));
    const profile = { ...emptyTasteProfile(), watchedIds: ['stash:scene:s-0', 'stash:scene:s-1'] };

    const p1 = selectEndlessShuffleFromLibrary(lib, profile, 1);
    const p2 = selectEndlessShuffleFromLibrary(lib, profile, 2);
    expect(p1).toHaveLength(25);
    expect(p2).toHaveLength(25);
    const p1Ids = new Set(p1.map((m) => m.id));
    expect(p1Ids.has('stash:scene:s-0')).toBe(false);
    expect(p2.some((m) => p1Ids.has(m.id))).toBe(false);
  });

  it('filters Throwback Gems (2012-2021), Long Scenes (40+ min), and tag groups accurately', () => {
    const lib = emptyVerifiedLibrary();
    lib.scenes = [
      makeRecord({ id: 'stash:scene:old-long', date: '2018-06-15', durationSeconds: 2700, tags: ['anal', 'creampie'] }),
      makeRecord({ id: 'stash:scene:new-short', date: '2025-11-01', durationSeconds: 1500, tags: ['threesome', 'lingerie'] }),
    ];

    expect(selectThrowbacksFromLibrary(lib, 1).map((m) => m.id)).toEqual(['stash:scene:old-long']);
    expect(selectLongScenesFromLibrary(lib, 1).map((m) => m.id)).toEqual(['stash:scene:old-long']);
    expect(recordMatchesTagGroup(lib.scenes[0], 'Anal')).toBe(true);
    expect(recordMatchesTagGroup(lib.scenes[1], 'Threesome')).toBe(true);
    expect(selectTagFromLibrary(lib, 'Lingerie', 1).map((m) => m.id)).toEqual(['stash:scene:new-short']);
  });

  it('boosts watched performers/studios/tags in Recommended For You', () => {
    const lib = emptyVerifiedLibrary();
    lib.scenes = [
      makeRecord({ id: 'stash:scene:plain', studioId: 'other', performerIds: ['p-other'], tags: ['pov'], popularityScore: 50 }),
      makeRecord({ id: 'stash:scene:fav', studioId: 'st-fav', performerIds: ['p-fav'], tags: ['milf', 'creampie', 'lingerie'], popularityScore: 50 }),
    ];
    const profile = {
      ...emptyTasteProfile(),
      studioWeights: { 'st-fav': { id: 'st-fav', name: 'Fav Studio', count: 3 } },
      performerWeights: { 'p-fav': { id: 'p-fav', name: 'Fav Star', count: 3 } },
      tagWeights: { MILF: 3, Creampie: 2, Lingerie: 2 },
    };
    const recs = selectRecommendedFromLibrary(lib, profile, new Set(), 1);
    expect(recs).toHaveLength(2);
    expect(recs.map((r) => r.id)).toContain('stash:scene:fav');
  });
});

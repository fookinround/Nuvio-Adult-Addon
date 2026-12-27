import { describe, expect, it } from 'vitest';
import type { IndexerResult } from '../src/types/metadata';
import {
  advanceHarvestCursor,
  canQueueMoreAutoCache,
  emptyVerifiedLibrary,
  pickBestAutoCacheCandidate,
  reconcilePendingCacheJobs,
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

  it('supports duplicate-free endless shuffle pagination (30/page) and excludes watched scenes', () => {
    const lib = emptyVerifiedLibrary();
    lib.scenes = Array.from({ length: 70 }, (_, i) => makeRecord({ id: `stash:scene:s-${i}` }));
    const profile = { ...emptyTasteProfile(), watchedIds: ['stash:scene:s-0', 'stash:scene:s-1'] };

    const p1 = selectEndlessShuffleFromLibrary(lib, profile, 1);
    const p2 = selectEndlessShuffleFromLibrary(lib, profile, 2);
    expect(p1).toHaveLength(30);
    expect(p2).toHaveLength(30);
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

  it('enforces daily cap (15/day) and active TorBox Pro slot guardrail (< 6)', () => {
    const lib = emptyVerifiedLibrary();
    lib.dailyCacheCount = { date: '2026-12-12', count: 14 };
    expect(canQueueMoreAutoCache(lib, 5, '2026-12-12', 15)).toBe(true);
    expect(canQueueMoreAutoCache(lib, 6, '2026-12-12', 15)).toBe(false);

    lib.dailyCacheCount = { date: '2026-12-12', count: 15 };
    expect(canQueueMoreAutoCache(lib, 0, '2026-12-12', 15)).toBe(false);
    // Resets automatically on a new day
    expect(canQueueMoreAutoCache(lib, 0, '2026-12-13', 15)).toBe(true);
  });

  it('picks 1080p high-confidence non-compilation auto-cache candidate and enforces seeders >= 2', () => {
    const candidates: IndexerResult[] = [
      { title: 'Compilation Pack 1080p', protocol: 'usenet', indexer: 'NZBFinder', downloadUrl: 'https://x/1', sizeBytes: 2e9, resolution: '1080p', matchScore: 95, isCompilation: true },
      { title: 'Low Seed Torrent', protocol: 'torrent', indexer: 'Knaben', magnetUrl: 'magnet:?xt=1', seeders: 1, sizeBytes: 2e9, resolution: '1080p', matchScore: 90 },
      { title: 'Good 720p NZB', protocol: 'usenet', indexer: 'NZBFinder', downloadUrl: 'https://x/2', sizeBytes: 1e9, resolution: '720p', matchScore: 85 },
      { title: 'Best 1080p NZB', protocol: 'usenet', indexer: 'NZBFinder', downloadUrl: 'https://x/3', sizeBytes: 2e9, resolution: '1080p', matchScore: 80 },
    ];
    expect(pickBestAutoCacheCandidate(candidates)?.title).toBe('Best 1080p NZB');
  });

  it('reconciles pending TorBox jobs: promotes ready, keeps active, cleans stalled > 30 min', () => {
    const now = 1_700_000_000_000;
    const rec = reconcilePendingCacheJobs({
      now,
      pending: [
        { sceneId: 'stash:scene:ready', protocol: 'usenet', torboxId: 101, record: makeRecord({ id: 'stash:scene:ready' }), queuedAt: now - 5 * 60_000 },
        { sceneId: 'stash:scene:active', protocol: 'usenet', torboxId: 102, record: makeRecord({ id: 'stash:scene:active' }), queuedAt: now - 5 * 60_000 },
        { sceneId: 'stash:scene:stalled', protocol: 'torrent', torboxId: 201, record: makeRecord({ id: 'stash:scene:stalled' }), queuedAt: now - 35 * 60_000 },
      ],
      usenetList: [
        { id: 101, name: 'Ready NZB', download_finished: true, progress: 1 },
        { id: 102, name: 'Active NZB', download_state: 'downloading', progress: 0.4 },
      ],
      torrentList: [
        { id: 201, name: 'Stalled Torrent', download_state: 'downloading', progress: 0.1 },
      ],
    });
    expect(rec.promoted.map((r) => r.id)).toEqual(['stash:scene:ready']);
    expect(rec.stillPending.map((r) => r.sceneId)).toEqual(['stash:scene:active']);
    expect(rec.stalledOrFailed.map((r) => r.sceneId)).toEqual(['stash:scene:stalled']);
  });
});

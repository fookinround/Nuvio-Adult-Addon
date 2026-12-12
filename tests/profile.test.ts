import { describe, expect, it } from 'vitest';
import { isAllowedMediaItem, tasteBoostScore } from '../src/providers/filters';
import {
  cleanSceneTitle,
  frameHeroBackdropUrl,
  frameStudioLogoUrl,
  mediaItemToMetaDetail,
  mediaItemToMetaPreview,
} from '../src/providers/metadata';
import type { NormalizedMediaItem } from '../src/types/metadata';
import {
  applyScenePlayToProfile,
  buildStashFilename,
  emptyTasteProfile,
  getTopPreferenceTags,
  getTopWatchedPerformerIds,
  getTopWatchedStudioIds,
} from '../src/utils/profile';

const baseScene: NormalizedMediaItem = {
  id: 'sc-100',
  source: 'stash',
  kind: 'scene',
  title: 'Stepsis Claims She Has Willpower - S43:E2',
  date: '2026-12-05',
  durationSeconds: 1800,
  poster: 'https://stashdb.org/images/scene.jpg',
  site: { id: 's1', source: 'stash', name: '50 Plus MILFs' },
  performers: [
    { id: 'p1', source: 'stash', name: 'Diana Douglas', gender: 'FEMALE', image: 'https://stashdb.org/images/diana.jpg' },
    { id: 'p2', source: 'stash', name: 'Johnny Male', gender: 'MALE', image: 'https://stashdb.org/images/johnny.jpg' },
  ],
  tags: ['MILF', 'Hardcore', 'Big Tits', 'Double Penetration'],
};

describe('60-preference polish: titles, logos, cast, filters & KV profile', () => {
  it('cleans noisy episode/site codes from titles and frames studio logos & hero backdrops on pure black', () => {
    expect(cleanSceneTitle('Stepsis Claims She Has Willpower - S43:E2')).toBe(
      'Stepsis Claims She Has Willpower'
    );
    expect(cleanSceneTitle('[ABC-123] Poolside Fun #98765')).toBe('Poolside Fun');
    const framed = frameStudioLogoUrl('https://stashdb.org/images/logo-1');
    expect(framed).toContain('wsrv.nl');
    expect(framed).toContain('w=800&h=450&fit=contain&cbg=000000&output=png');

    const hero = frameHeroBackdropUrl('https://stashdb.org/images/scene.jpg');
    expect(hero).toContain('wsrv.nl');
    expect(hero).toContain('w=1600&h=640&fit=contain&cbg=000000&output=webp');

    const preview = mediaItemToMetaPreview(baseScene);
    expect(preview.poster).toBe('https://stashdb.org/images/scene.jpg');
    expect(preview.background).toBe(hero);
  });

  it('includes female performers only in Cast, app_extras.cast headshots, and scene description', () => {
    const detail = mediaItemToMetaDetail(baseScene);
    expect(detail.cast).toEqual(['Diana Douglas']);
    expect(detail.app_extras?.cast).toEqual([
      { name: 'Diana Douglas', character: 'Performer', photo: 'https://stashdb.org/images/diana.jpg' },
    ]);
    expect(detail.description).not.toContain('Johnny Male');
    expect(detail.description).toContain('Diana Douglas');
    expect(detail.runtime).toBe('30 min');
  });

  it('enforces 25+/no-teen, blocked niches, solo exclusion, 15-min Home filter, and 2012+ era', () => {
    expect(isAllowedMediaItem(baseScene, 'straight', { minDurationSeconds: 900, minYear: 2012 })).toBe(true);
    expect(isAllowedMediaItem({ ...baseScene, durationSeconds: 600 }, 'straight', { minDurationSeconds: 900 })).toBe(false);
    expect(isAllowedMediaItem({ ...baseScene, date: '2011-05-01' }, 'straight')).toBe(false);
    expect(isAllowedMediaItem({ ...baseScene, tags: ['Teen', 'Schoolgirl'] }, 'straight')).toBe(false);
    expect(isAllowedMediaItem({ ...baseScene, tags: ['BDSM', 'Bondage'] }, 'straight')).toBe(false);
    expect(isAllowedMediaItem({ ...baseScene, tags: ['Foot Fetish'] }, 'straight')).toBe(false);
    expect(isAllowedMediaItem({ ...baseScene, tags: ['Solo Female'] }, 'straight')).toBe(false);
    expect(tasteBoostScore(baseScene)).toBeGreaterThanOrEqual(35);
  });

  it('logs plays into Recently Watched, watched studios/performers, tag weights, and Backup Queue', () => {
    let profile = emptyTasteProfile();
    profile = applyScenePlayToProfile(profile, {
      sceneId: 'stash:scene:sc-100',
      preview: mediaItemToMetaPreview(baseScene),
      item: baseScene,
      protocol: 'easynews',
      url: 'https://members.easynews.com/dl/example.mp4',
      releaseTitle: '50PlusMILFs.26.12.05.Diana.Douglas.1080p.mp4',
    });
    expect(profile.recentWatched).toHaveLength(1);
    expect(profile.watchedIds).toContain('stash:scene:sc-100');
    expect(getTopPreferenceTags(profile, 3)).toContain('MILF');
    expect(getTopPreferenceTags(profile, 3)).not.toContain('Hardcore');
    expect(getTopWatchedStudioIds(profile)).toEqual(['s1']);
    expect(getTopWatchedPerformerIds(profile)).toEqual(['p1']);
    expect(buildStashFilename(baseScene)).toBe(
      '50 Plus MILFs - 2026-12-05 - Diana Douglas - Stepsis Claims She Has Willpower - S43E2.mp4'
    );
    expect(profile.backupQueue[0].protocol).toBe('easynews');
  });
});

import { describe, expect, it } from 'vitest';
import {
  isAllowedMediaItem,
  isAllowedPerformer,
  isAllowedStudio,
} from '../src/providers/filters';
import type { NormalizedMediaItem } from '../src/types/metadata';

const baseScene: NormalizedMediaItem = {
  id: '1',
  source: 'stash',
  kind: 'scene',
  title: 'Poolside Fun',
  site: { id: 's1', source: 'stash', name: 'Vixen' },
  performers: [
    { id: 'p1', source: 'stash', name: 'Angela White', gender: 'FEMALE' },
    { id: 'p2', source: 'stash', name: 'Johnny Sins', gender: 'MALE' },
  ],
  tags: ['Glamour'],
};

describe('straight-only content filters', () => {
  it('allows straight scenes with female + male performers', () => {
    expect(isAllowedMediaItem(baseScene, 'straight')).toBe(true);
  });

  it('blocks male-only / gay scenes', () => {
    const gayScene: NormalizedMediaItem = {
      ...baseScene,
      performers: [
        { id: 'p2', source: 'stash', name: 'Guy One', gender: 'MALE' },
        { id: 'p3', source: 'stash', name: 'Guy Two', gender: 'MALE' },
      ],
    };
    expect(isAllowedMediaItem(gayScene, 'straight')).toBe(false);
    expect(isAllowedMediaItem(gayScene, 'all')).toBe(true);
  });

  it('blocks trans performers and trans-tagged scenes', () => {
    const transScene: NormalizedMediaItem = {
      ...baseScene,
      performers: [
        { id: 'p1', source: 'stash', name: 'Performer', gender: 'TRANSGENDER_FEMALE' },
        { id: 'p2', source: 'stash', name: 'Guy', gender: 'MALE' },
      ],
    };
    expect(isAllowedMediaItem(transScene, 'straight')).toBe(false);

    const taggedTrans: NormalizedMediaItem = {
      ...baseScene,
      tags: ['Trans', 'Glamour'],
    };
    expect(isAllowedMediaItem(taggedTrans, 'straight')).toBe(false);
  });

  it('filters performers to female-only in straight mode', () => {
    expect(
      isAllowedPerformer({ id: '1', source: 'stash', name: 'Angela White', gender: 'FEMALE' }, 'straight')
    ).toBe(true);
    expect(
      isAllowedPerformer({ id: '2', source: 'stash', name: 'Johnny Sins', gender: 'MALE' }, 'straight')
    ).toBe(false);
    expect(
      isAllowedPerformer(
        { id: '3', source: 'stash', name: 'Daisy Taylor', gender: 'TRANSGENDER_FEMALE' },
        'straight'
      )
    ).toBe(false);
  });

  it('blocks gay and trans studios in straight mode', () => {
    expect(isAllowedStudio({ id: '1', source: 'stash', name: 'Vixen' }, 'straight')).toBe(true);
    expect(isAllowedStudio({ id: '2', source: 'stash', name: 'Men.com' }, 'straight')).toBe(false);
    expect(isAllowedStudio({ id: '3', source: 'stash', name: 'TransAngels' }, 'straight')).toBe(false);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildEasynewsDownloadUrl,
  EASYNEWS_PINNED_FARM,
  enforceLaxHost,
  resolveEasynewsDirectUrl,
  searchEasynews,
} from '../src/indexers/easynews';
import type { NormalizedMediaItem } from '../src/types/metadata';

const sampleScene: NormalizedMediaItem = {
  id: 'sc-lax',
  source: 'stash',
  kind: 'scene',
  title: 'Backyard Fun',
  date: '2026-12-01',
  site: { id: 's1', source: 'stash', name: 'Mom Swap' },
  performers: [{ id: 'p1', source: 'stash', name: 'Dee Williams', gender: 'FEMALE' }],
  tags: ['MILF'],
};

describe('Easynews LAX location lock (anti-regression)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('locks EASYNEWS_PINNED_FARM strictly to lax and always builds /lax/ download URLs', () => {
    expect(EASYNEWS_PINNED_FARM).toBe('lax');
    const url = buildEasynewsDownloadUrl(
      'https://members.easynews.com/dl',
      443,
      'abc123',
      '.mp4',
      'MomSwap.26.12.01.Dee.Williams.1080p',
      'sigtoken'
    );
    expect(url).toContain('/dl/lax/443/');
    expect(url).not.toContain('/auto/');
    expect(url).not.toContain('/iad/');
  });

  it('rewrites non-LAX Easynews redirect hosts (iad/ams/fra) strictly to lax-dl-*', () => {
    expect(enforceLaxHost('https://lax-dl-03.easynews.com:443/dl/xyz')).toBe(
      'https://lax-dl-03.easynews.com/dl/xyz'
    );
    expect(enforceLaxHost('https://iad-dl-06.easynews.com:443/dl/xyz')).toBe(
      'https://lax-dl-06.easynews.com/dl/xyz'
    );
    expect(enforceLaxHost('https://ams-dl-02.easynews.com:445/dl/xyz')).toBe(
      'https://lax-dl-02.easynews.com:445/dl/xyz'
    );
  });

  it('ignores non-LAX dlFarm returned by Easynews search API and still emits /lax/ URLs', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          downURL: 'https://members.easynews.com/dl',
          dlFarm: 'iad',
          dlPort: 443,
          data: [
            {
              '0': 'hash999',
              '10': 'MomSwap.26.12.01.Dee.Williams.Backyard.Fun.1080p',
              '11': '.mp4',
              rawSize: 2_000_000_000,
              fullres: '1920x1080',
              sig: 'testsig',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const results = await searchEasynews({
      username: 'u',
      password: 'p',
      query: 'MomSwap Dee Williams',
      mediaItem: sampleScene,
    });

    expect(results).toHaveLength(1);
    expect(results[0].downloadUrl).toContain('/dl/lax/443/');
    expect(results[0].downloadUrl).not.toContain('/iad/');
  });

  it('enforces lax-dl host even if Easynews HEAD redirect tries to send iad-dl', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: 'https://iad-dl-06.easynews.com:443/dl/signed-video.mp4' },
      })
    );

    const resolved = await resolveEasynewsDirectUrl(
      'https://members.easynews.com/dl/lax/443/hash999.mp4/video.mp4?sig=testsig',
      'u',
      'p'
    );
    expect(new URL(resolved).hostname).toBe('lax-dl-06.easynews.com');
  });
});

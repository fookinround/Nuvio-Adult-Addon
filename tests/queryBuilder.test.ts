import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/env';
import { parseNewznabXml } from '../src/indexers/newznab';
import {
  buildSearchQueries,
  parseReleaseInfo,
  rankAndFilterResults,
  scoreCandidate,
} from '../src/indexers/queryBuilder';
import type { IndexerResult, NormalizedMediaItem } from '../src/types/metadata';
import { md5Hex } from '../src/utils/crypto';

const sampleScene: NormalizedMediaItem = {
  id: 'scene-1',
  source: 'tpdb',
  kind: 'scene',
  title: 'Midnight Poolside',
  date: '2025-04-18',
  site: { id: 'site-1', source: 'tpdb', name: 'Vixen' },
  performers: [{ id: 'perf-1', source: 'tpdb', name: 'Jane Doe' }],
  tags: ['Glamour'],
};

const sampleJav: NormalizedMediaItem = {
  id: 'jav-1',
  source: 'tpdb',
  kind: 'jav',
  title: 'Tokyo Story',
  code: 'SSIS-123',
  date: '2024-09-10',
  performers: [{ id: 'perf-2', source: 'tpdb', name: 'Yua Mikami' }],
  tags: ['JAV'],
};

describe('queryBuilder', () => {
  it('generates tiered scene queries starting with CompactStudio + Performer, Date + Performer, and Performer', () => {
    const queries = buildSearchQueries(sampleScene);
    expect(queries[0]).toBe('Vixen Jane Doe');
    expect(queries).toContain('25.04.18 Jane Doe');
    expect(queries).toContain('Jane Doe');
  });

  it('compacts studio names with apostrophes/spaces and matches ±3 day date drift', () => {
    const scene: NormalizedMediaItem = {
      id: 'aj-1',
      source: 'stash',
      kind: 'scene',
      title: 'Dee Williams Offers Dating Advice with Hands-On Tips for Her Stepson',
      date: '2026-12-03',
      site: { id: 's-aj', source: 'stash', name: "Aunt Judy's XXX" },
      performers: [{ id: 'p-dw', source: 'stash', name: 'Dee Williams' }],
      tags: [],
    };
    const queries = buildSearchQueries(scene);
    expect(queries[0]).toBe('AuntJudysXXX Dee Williams');
    expect(
      scoreCandidate('AuntJudysXXX.26.12.04.Dee.Williams.XXX.1080p.MP4-WRB', scene)
    ).toBeGreaterThanOrEqual(80);
    expect(
      scoreCandidate('ARPorn.Stepmom.Knows.Breast.Dee.Williams.Oculus.Go.4K_VR', scene)
    ).toBeLessThan(40);
  });

  it('prioritizes JAV code for JAV items', () => {
    const queries = buildSearchQueries(sampleJav);
    expect(queries[0]).toBe('SSIS-123');
    expect(queries).toContain('SSIS123');
  });

  it('parses resolution, codec, and filters junk releases', () => {
    expect(parseReleaseInfo('Vixen.25.04.18.Jane.Doe.2160p.HEVC.MP4')).toEqual({
      resolution: '2160p',
      codec: 'HEVC',
      isJunk: false,
    });
    expect(parseReleaseInfo('Vixen.25.04.18.Jane.Doe.IMAGESET.zip').isJunk).toBe(true);
    expect(parseReleaseInfo('Vixen.25.04.18.sample.1080p.mp4').isJunk).toBe(true);
  });

  it('scores accurate scene matches higher than unrelated releases', () => {
    const exact = scoreCandidate('Vixen.25.04.18.Jane.Doe.Midnight.Poolside.2160p.MP4', sampleScene);
    const partial = scoreCandidate('Vixen.24.01.01.Other.Actress.1080p.MP4', sampleScene);
    expect(exact).toBeGreaterThanOrEqual(80);
    expect(exact).toBeGreaterThan(partial);
  });

  it('parses Newznab XML and ignores passworded or junk items', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/">
      <channel>
        <item>
          <title>Vixen.25.04.18.Jane.Doe.Midnight.Poolside.2160p.HEVC.MP4</title>
          <link>https://nzbfinder.ws/getnzb/abc123.nzb</link>
          <enclosure url="https://nzbfinder.ws/getnzb/abc123.nzb" length="4294967296" type="application/x-nzb" />
          <newznab:attr name="size" value="4294967296" />
          <newznab:attr name="password" value="0" />
        </item>
        <item>
          <title>Vixen.25.04.18.Jane.Doe.Passworded.1080p.MP4</title>
          <link>https://nzbfinder.ws/getnzb/bad.nzb</link>
          <newznab:attr name="password" value="1" />
        </item>
      </channel>
    </rss>`;

    const results = parseNewznabXml(xml, 'NZBFinder', sampleScene);
    expect(results).toHaveLength(1);
    expect(results[0].indexer).toBe('NZBFinder');
    expect(results[0].resolution).toBe('2160p');
    expect(results[0].codec).toBe('HEVC');
    expect(results[0].sizeBytes).toBe(4294967296);
    expect(results[0].cacheHash).toHaveLength(32);
  });

  it('ranks cached results first, then resolution, and applies minResolution/cachedOnly', () => {
    const base: IndexerResult[] = [
      {
        title: 'Uncached 4K',
        protocol: 'usenet',
        indexer: 'NZBFinder',
        downloadUrl: 'https://example.com/1.nzb',
        sizeBytes: 5 * 1024 ** 3,
        resolution: '2160p',
        matchScore: 90,
        cached: false,
        cacheHash: 'hash1',
      },
      {
        title: 'Cached 1080p',
        protocol: 'usenet',
        indexer: 'Treasure Maps',
        downloadUrl: 'https://example.com/2.nzb',
        sizeBytes: 2 * 1024 ** 3,
        resolution: '1080p',
        matchScore: 90,
        cached: true,
        cacheHash: 'hash2',
      },
      {
        title: 'Cached 720p',
        protocol: 'torrent',
        indexer: 'Prowlarr',
        magnetUrl: 'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        sizeBytes: 1 * 1024 ** 3,
        resolution: '720p',
        matchScore: 90,
        cached: true,
        cacheHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    ];

    const cfg = resolveConfig({}, { minResolution: '1080p', cachedOnly: false });
    const ranked = rankAndFilterResults(base, cfg);
    expect(ranked.map((r) => r.title)).toEqual(['Cached 1080p', 'Uncached 4K']);

    const cachedOnlyCfg = resolveConfig({}, { cachedOnly: true });
    const cachedRanked = rankAndFilterResults(base, cachedOnlyCfg);
    expect(cachedRanked.map((r) => r.title)).toEqual(['Cached 1080p', 'Cached 720p']);
  });

  it('computes RFC 1321 compliant MD5 hex digests for TorBox Usenet cache checks', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
  });
});

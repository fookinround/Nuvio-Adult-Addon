import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/env';
import { parseNewznabXml } from '../src/indexers/newznab';
import {
  buildSearchQueries,
  buildSearchQueryWaves,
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

  it('parses resolution, codec, container, VR junk, and compilations', () => {
    expect(parseReleaseInfo('Vixen.25.04.18.Jane.Doe.2160p.HEVC.MP4')).toEqual({
      resolution: '2160p',
      codec: 'HEVC',
      container: 'mp4',
      isJunk: false,
      isCompilation: false,
      isSplitScenes: false,
    });
    expect(parseReleaseInfo('Vixen.25.04.18.Jane.Doe.IMAGESET.zip').isJunk).toBe(true);
    expect(parseReleaseInfo('Vixen.25.04.18.sample.1080p.mp4').isJunk).toBe(true);
    expect(parseReleaseInfo('VRBangers.25.04.18.Jane.Doe.180x180.Oculus.4K.mp4').isJunk).toBe(true);
    expect(parseReleaseInfo('Best.Of.MILF.Compilation.2025.1080p.mp4').isCompilation).toBe(true);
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

  it('hides uncached NZBs, ranks Easynews 1080p MP4 first, and puts compilations last', () => {
    const base: IndexerResult[] = [
      {
        title: 'Uncached 4K NZB',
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
        title: 'Cached 1080p TorBox',
        protocol: 'usenet',
        indexer: 'Treasure Maps',
        downloadUrl: 'https://example.com/2.nzb',
        sizeBytes: 2 * 1024 ** 3,
        resolution: '1080p',
        container: 'mp4',
        matchScore: 90,
        cached: true,
        cacheHash: 'hash2',
      },
      {
        title: 'Easynews 4K MP4',
        protocol: 'easynews',
        indexer: 'Easynews',
        downloadUrl: 'https://members.easynews.com/dl/4k.mp4',
        sizeBytes: 4 * 1024 ** 3,
        resolution: '2160p',
        container: 'mp4',
        matchScore: 90,
        cached: true,
        cacheHash: 'en-4k',
      },
      {
        title: 'Easynews 1080p MP4',
        protocol: 'easynews',
        indexer: 'Easynews',
        downloadUrl: 'https://members.easynews.com/dl/1080p.mp4',
        sizeBytes: 2.1 * 1024 ** 3,
        resolution: '1080p',
        codec: 'H.264',
        container: 'mp4',
        matchScore: 90,
        cached: true,
        cacheHash: 'en-1080',
      },
      {
        title: 'Easynews Best Of Compilation',
        protocol: 'easynews',
        indexer: 'Easynews',
        downloadUrl: 'https://members.easynews.com/dl/comp.mp4',
        sizeBytes: 3 * 1024 ** 3,
        resolution: '1080p',
        container: 'mp4',
        isCompilation: true,
        matchScore: 90,
        cached: true,
        cacheHash: 'en-comp',
      },
    ];

    const cfg = resolveConfig({}, { minResolution: '1080p', cachedOnly: false });
    const ranked = rankAndFilterResults(base, cfg);
    expect(ranked.map((r) => r.title)).toEqual([
      'Cached 1080p TorBox',
      'Easynews 1080p MP4',
      'Easynews 4K MP4',
      'Easynews Best Of Compilation',
    ]);
  });

  it('computes RFC 1321 compliant MD5 hex digests for TorBox Usenet cache checks', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
  });

  it('prioritizes StashDB creditedAs names, folds diacritics, and scores studio abbreviations + ±7d lag', () => {
    const aliasScene: NormalizedMediaItem = {
      id: 'gm-1',
      source: 'stash',
      kind: 'scene',
      title: 'Horny granny orgasms hard',
      date: '2026-12-05',
      site: { id: 's-gm', source: 'stash', name: 'Grandmams', network: 'Adult Prime' },
      performers: [
        {
          id: 'p-st',
          source: 'stash',
          name: 'Sporting Terry',
          creditedAs: 'Sarah Nowakova',
          aliases: ['Sarah Nowakova'],
          gender: 'FEMALE',
        },
      ],
      tags: [],
    };
    const waves = buildSearchQueryWaves(aliasScene);
    expect(waves.wave1).toEqual([
      'Grandmams Sarah Nowakova',
      'Grandmams 26.12.05',
      '26.12.05 Sarah Nowakova',
      'Sarah Nowakova horny granny orgasms hard',
    ]);
    expect(waves.wave2).toContain('Grandmams Sporting Terry');
    expect(
      scoreCandidate('GrandMams.26.12.05.Sarah.Nowakova.Solo.XXX.2160p', aliasScene)
    ).toBeGreaterThanOrEqual(80);

    const pmlScene: NormalizedMediaItem = {
      id: 'pml-1',
      source: 'stash',
      kind: 'scene',
      title: 'Chloé Surreal & Pixel Pixie',
      date: '2026-10-09',
      site: { id: 's-50', source: 'stash', name: '50 Plus MILFs', network: 'The Score Group' },
      performers: [
        {
          id: 'p-pp',
          source: 'stash',
          name: 'Charice Pixel Pixie',
          creditedAs: 'Pixel Pixie',
          gender: 'FEMALE',
        },
        {
          id: 'p-cs',
          source: 'stash',
          name: 'Chloé Surreal',
          gender: 'FEMALE',
        },
      ],
      tags: [],
    };
    const pmlWaves = buildSearchQueryWaves(pmlScene);
    expect(pmlWaves.wave2).toContain('50PlusMILFs Chloe Surreal');
    // Matches studio abbrev 'pml' (+20), ±5 day lag (+15), female performer (+25) => 60 >= 40
    expect(scoreCandidate('pml.26.10.14.pixel.pixie.hardcore.1080p', pmlScene)).toBeGreaterThanOrEqual(60);
    // Diacritic folding: Chloe matches Chloé
    expect(scoreCandidate('50PlusMILFs.26.10.09.Chloe.Surreal.1080p', pmlScene)).toBeGreaterThanOrEqual(80);
  });

  it('generates volume/number query variants and boosts title-only Full Movie DVD matches', () => {
    const dvd: NormalizedMediaItem = {
      id: 'm-1',
      source: 'tpdb',
      kind: 'movie',
      title: 'MILF Jugs 8',
      date: '2024-03-10',
      site: { id: '6485', source: 'tpdb', name: 'Score' },
      performers: [],
      tags: ['MILF', 'Big Tits'],
    };
    const waves = buildSearchQueryWaves(dvd);
    expect(waves.wave1).toContain('MILF Jugs 8');
    expect(waves.wave1).toContain('MILF Jugs 08');
    expect(waves.wave2).toContain('MILF Jugs Vol 8');
    // Title-only DVD filename without studio/date/performers should score >= 65
    expect(scoreCandidate('MILF.Jugs.Vol.08.XXX.1080p.WEB-DL.mp4', dvd)).toBeGreaterThanOrEqual(65);
    // Wrong volume number (14 or 18) or digit inside "2024"/"1080p" MUST be rejected (<= 15)
    expect(scoreCandidate('MILF.Jugs.Vol.14.2024.1080p.mp4', dvd)).toBeLessThanOrEqual(15);
    expect(scoreCandidate('MILF.Jugs.18.XXX.1080p.mp4', dvd)).toBeLessThanOrEqual(15);
  });
});

import { pickRdLink } from '../src/debrid/realdebrid';
import { pickMainVideoFile } from '../src/debrid/torbox';

describe('strict matching regression suite (live audit cases)', () => {
  it('rejects wrong-date scene releases even when studio and performer match', () => {
    const lezley: NormalizedMediaItem = {
      id: 'lz-1',
      source: 'stash',
      kind: 'scene',
      title: 'No cake, no candles, no party. Just Lezley Zen, ready to blow',
      date: '2026-12-20',
      site: { id: 's-mfhm', source: 'stash', name: "My Friend's Hot Mom" },
      performers: [{ id: 'p-lz', source: 'stash', name: 'Lezley Zen', gender: 'FEMALE' }],
      tags: ['MILF'],
    };
    expect(
      scoreCandidate('MyFriendsHotMom 15 04 16 Lezley Zen XXX 1080p MP4 KTR [XC]', lezley)
    ).toBeLessThanOrEqual(15);
    expect(
      scoreCandidate('MyFriendsHotMom 26 12 20 Lezley Zen XXX 1080p MP4-IEVA [XC]', lezley)
    ).toBeGreaterThanOrEqual(80);

    const diva: NormalizedMediaItem = {
      id: 'dm-1',
      source: 'stash',
      kind: 'scene',
      title: 'MILFs strap on',
      date: '2026-12-26',
      site: { id: 's-pm', source: 'stash', name: 'Prime Mature' },
      performers: [{ id: 'p-dm', source: 'stash', name: 'Diva Magnetta', gender: 'FEMALE' }],
      tags: ['Mature'],
    };
    expect(
      scoreCandidate('PrimeMature 26 12 12 Diva Magnetta Hardcore XXX 1080p MP4-WRB', diva)
    ).toBeLessThanOrEqual(15);

    const kathy: NormalizedMediaItem = {
      id: 'kd-1',
      source: 'stash',
      kind: 'scene',
      title: 'Fingers & Toys Hit The Spot For Kathy Deep',
      date: '2026-12-24',
      site: { id: 's-pml', source: 'stash', name: 'Porn Mega Load' },
      performers: [{ id: 'p-kd', source: 'stash', name: 'Kathy Deep', gender: 'FEMALE' }],
      tags: ['Big Ass'],
    };
    expect(
      scoreCandidate('PornMegaLoad 26 01 23 Kathy Deep Hardcore 42101 XXX 1080p MP4-W', kathy)
    ).toBeLessThanOrEqual(15);
  });

  it('rejects cross-studio prefix leaks, wrong actresses, and dropped-initial substring matches', () => {
    const diva: NormalizedMediaItem = {
      id: 'dm-1',
      source: 'stash',
      kind: 'scene',
      title: 'MILFs strap on',
      date: '2026-12-26',
      site: { id: 's-pm', source: 'stash', name: 'Prime Mature' },
      performers: [{ id: 'p-dm', source: 'stash', name: 'Diva Magnetta', gender: 'FEMALE' }],
      tags: ['Mature'],
    };
    expect(
      scoreCandidate('FamilyScrew 26 12 24 Diva Magnetta XXX 1080p MP4-WRB [XC]', diva)
    ).toBeLessThanOrEqual(15);

    const dee: NormalizedMediaItem = {
      id: 'dw-1',
      source: 'stash',
      kind: 'scene',
      title: 'Dual Delight- Exploring W/strap on- Starring Dee Williams & Syren De Mer',
      date: '2025-06-14',
      site: { id: 's-1111', source: 'stash', name: '1111 Customs' },
      performers: [
        { id: 'p-dw', source: 'stash', name: 'Dee Williams', gender: 'FEMALE' },
        { id: 'p-sdm', source: 'stash', name: 'Syren De Mer', gender: 'FEMALE' },
      ],
      tags: [],
    };
    expect(
      scoreCandidate(
        'AdultTime.25.06.13.Dee.Williams.Aria.Sloane.Elise.Graves.Sugar.Doesnt.Come.For.Free.XXX.1080p.mp4',
        dee
      )
    ).toBeLessThanOrEqual(15);

    const kiki: NormalizedMediaItem = {
      id: 'kd-2',
      source: 'stash',
      kind: 'scene',
      title: "Busty MILF Kiki D'Aire finds a big cock to suck and fuck",
      date: '2023-03-10',
      site: { id: 's-mfhm', source: 'stash', name: "My Friend's Hot Mom" },
      performers: [{ id: 'p-kiki', source: 'stash', name: 'Kiki Daire', gender: 'FEMALE' }],
      tags: ['MILF'],
    };
    expect(
      scoreCandidate('MyFriendsHotMom.23.03.17.Athena.Anderson.XXX.1080p.MP4-WRB.mp4', kiki)
    ).toBeLessThanOrEqual(15);

    const muffmaid: NormalizedMediaItem = {
      id: 'mm-1',
      source: 'stash',
      kind: 'scene',
      title: "The Muffmaid's Tail: Maya Sinn Eats Out 9 Hairy Mature Women",
      date: '2026-12-24',
      site: { id: 's-mnl', source: 'stash', name: 'Mature NL' },
      performers: [
        { id: 'p-ac', source: 'stash', name: 'Alexis C', gender: 'FEMALE' },
        { id: 'p-ms', source: 'stash', name: 'Maya Sinn', gender: 'FEMALE' },
      ],
      tags: ['Mature'],
    };
    expect(
      scoreCandidate('StrapLez 26 12 24 Vixi Rafi And Alexis Crystal Playing Your Game 2 XXX 1080p MP4-WRB', muffmaid)
    ).toBeLessThanOrEqual(15);
  });

  it('preserves valid title-only, dateless, and abbreviated scene releases', () => {
    const nurse: NormalizedMediaItem = {
      id: 'gb-1',
      source: 'stash',
      kind: 'scene',
      title: 'Nurse on duty, inhibitions off',
      date: '2026-12-20',
      site: { id: 's-gb', source: 'stash', name: 'Group Banged' },
      performers: [{ id: 'p-cc', source: 'stash', name: 'Cony Clay', gender: 'FEMALE' }],
      tags: [],
    };
    expect(
      scoreCandidate('GroupBanged 26 12 20 Nurse On Duty Inhibitions Off XXX 1080p MP4-WRB [XC]', nurse)
    ).toBeGreaterThanOrEqual(75);

    const wgp: NormalizedMediaItem = {
      id: 'wgp-1',
      source: 'stash',
      kind: 'scene',
      title: "Seducing My Husband's Nurse",
      date: '2023-06-17',
      site: { id: 's-wgp', source: 'stash', name: 'When Girls Play' },
      performers: [
        { id: 'p-cl', source: 'stash', name: 'Coco Lovelock', gender: 'FEMALE' },
        { id: 'p-el', source: 'stash', name: 'Erica Lauren', gender: 'FEMALE' },
      ],
      tags: [],
    };
    expect(
      scoreCandidate('WhenGirlsPlay - Erica Lauren And Coco Lovelock Seducing My Husbands Nurse.mp4', wgp)
    ).toBeGreaterThanOrEqual(60);

    const sara: NormalizedMediaItem = {
      id: 'ps-1',
      source: 'stash',
      kind: 'scene',
      title: 'Sara Fucks Her Boyfriend',
      date: '2023-04-03',
      site: { id: 's-ps', source: 'stash', name: 'Private Society' },
      performers: [{ id: 'p-sn', source: 'stash', name: 'Sarah Nikki', gender: 'FEMALE' }],
      tags: [],
    };
    expect(
      scoreCandidate('Prvs.23.04.03.Sara.Fucks.Her.Boyfriend.mkv', sara)
    ).toBeGreaterThanOrEqual(60);
  });

  it('rejects movie month-digit collisions, VR leaks, extra leading words, mainstream movies, and single-scene clips', () => {
    const boyToy9: NormalizedMediaItem = {
      id: 'm-bt9',
      source: 'tpdb',
      kind: 'movie',
      title: 'My Grandma And Her Boy Toy 9',
      date: '2026-12-03',
      site: { id: '7746', source: 'tpdb', name: 'Mature XXX' },
      performers: [],
      tags: ['Granny', 'Mature'],
    };
    expect(
      scoreCandidate('22.09.2024_WEBDL_Yurievij_My.Grandma.and.Her.Boy.Toy.4_Mature.XXX_720p.mp4', boyToy9)
    ).toBeLessThanOrEqual(15);
    expect(scoreCandidate('My_Grandma_and_Her_Boy_Toy_9_720.mp4', boyToy9)).toBeGreaterThanOrEqual(68);

    const beyond: NormalizedMediaItem = {
      id: 'm-bl',
      source: 'tpdb',
      kind: 'movie',
      title: 'Beyond Limits',
      date: '2026-12-16',
      site: { id: '9094', source: 'tpdb', name: 'Pure Play Media' },
      performers: [],
      tags: [],
    };
    expect(parseReleaseInfo('Anna De Ville (CzechVR Fetish 137 Ass Stretched Beyond Limits!)').isJunk).toBe(true);
    expect(scoreCandidate('Debt Beyond Limits.mp4', beyond, { requireAdultContext: true })).toBeLessThanOrEqual(20);
    expect(
      scoreCandidate('beyond.limits.2025.1080p.web.h264-cbfm.mkv', beyond, { requireAdultContext: true })
    ).toBeLessThanOrEqual(20);

    const lexa: NormalizedMediaItem = {
      id: 'm-lr',
      source: 'tpdb',
      kind: 'movie',
      title: 'Lexa Raider & Friends',
      date: '2026-12-15',
      site: { id: '6485', source: 'tpdb', name: 'Score' },
      performers: [{ id: 'p-lr', source: 'tpdb', name: 'Lexa Raider', gender: 'FEMALE' }],
      tags: [],
    };
    expect(
      scoreCandidate('pml.26.01.16.lexa.raider.and.mishellxy.hardcore.42150.mp4', lexa)
    ).toBeLessThanOrEqual(15);

    const art: NormalizedMediaItem = {
      id: 'm-art',
      source: 'tpdb',
      kind: 'movie',
      title: 'Art Of Shared Surrender, The',
      date: '2026-12-02',
      site: { id: '9094', source: 'tpdb', name: 'Pure Play Media' },
      performers: [],
      tags: [],
    };
    expect(
      scoreCandidate('The.Art.of.Shared.Surrender.XXX.WEB-DL.x264.mp4', art, { requireAdultContext: true })
    ).toBeGreaterThanOrEqual(68);
  });

  it('ranks Exact Easynews ahead of weaker TorBox, while keeping TorBox #1 inside the same Exact tier', () => {
    const cfg = resolveConfig({}, { minResolution: 'any', cachedOnly: false });
    const items: IndexerResult[] = [
      {
        title: 'Weaker TorBox 60',
        protocol: 'torrent',
        indexer: 'Knaben',
        sizeBytes: 2e9,
        resolution: '1080p',
        container: 'mp4',
        matchScore: 60,
        cached: true,
        cacheHash: 'tb60',
      },
      {
        title: 'Exact Easynews 90',
        protocol: 'easynews',
        indexer: 'Easynews',
        downloadUrl: 'https://members.easynews.com/dl/a.mp4',
        sizeBytes: 2e9,
        resolution: '1080p',
        container: 'mp4',
        matchScore: 90,
        cached: true,
        cacheHash: 'en90',
      },
      {
        title: 'Exact TorBox 85',
        protocol: 'torrent',
        indexer: 'Knaben',
        sizeBytes: 2e9,
        resolution: '1080p',
        container: 'mp4',
        matchScore: 85,
        cached: true,
        cacheHash: 'tb85',
      },
    ];
    expect(rankAndFilterResults(items, cfg).map((r) => r.title)).toEqual([
      'Exact TorBox 85',
      'Exact Easynews 90',
      'Weaker TorBox 60',
    ]);
  });

  it('picks matching video file by matchHint on TorBox and Real-Debrid multi-file releases', () => {
    const tbFiles = [
      { id: 1, name: 'Pack/Other.Actress.Scene.1080p.mp4', size: 3_000_000_000 },
      { id: 2, name: 'Pack/Lezley.Zen.26.12.20.No.Cake.1080p.mp4', size: 1_500_000_000 },
      { id: 3, name: 'Pack/Lezley.Zen.Sample.mp4', size: 50_000_000 },
    ];
    expect(pickMainVideoFile(tbFiles, 'Lezley Zen No cake 26.12.20')?.id).toBe(2);

    const rdLink = pickRdLink(
      {
        id: 'rd1',
        filename: 'Pack',
        status: 'downloaded',
        progress: 100,
        files: [
          { id: 1, path: '/Other.Actress.mp4', bytes: 3_000_000_000, selected: 1 },
          { id: 2, path: '/Lezley.Zen.26.12.20.mp4', bytes: 1_500_000_000, selected: 1 },
        ],
        links: ['https://rd/link-other', 'https://rd/link-lezley'],
      },
      'Lezley Zen 26.12.20'
    );
    expect(rdLink).toBe('https://rd/link-lezley');
  });
});


import { TorBoxClient } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { buildSearchQueryWaves } from '../indexers/queryBuilder';
import { searchKnaben } from '../indexers/torrents';
import { isAllowedMediaItem } from '../providers/filters';
import { buildAddonId, mediaItemToMetaPreview } from '../providers/metadata';
import { TpdbClient } from '../providers/tpdb';
import type { ResolvedConfig } from '../types/config';
import type { IndexerResult, NormalizedMediaItem } from '../types/metadata';
import type { MetaPreview } from '../types/stremio';
import { HUB_PAGE_SIZE, rotateShuffle } from './library';

export const SCORE_TPDB_SITE_ID = '232e60de-089f-45e6-a6b2-403cac81e04f';
const MOVIES_LIBRARY_KEY = 'verified_movies_v1';
const MAX_VERIFIED_MOVIES = 300;
const REJECT_TTL_MS = 5 * 24 * 60 * 60 * 1000;
const MIN_FULL_MOVIE_BYTES = 1.2 * 1024 ** 3; // 1.2 GB floor to exclude short single-scene clips
const SINGLE_SCENE_REGEX = /\b(scene\s*\d+|sc\s*\d+|ep\s*\d+|part\s*\d+\s*of)\b/i;

export function isFullMovieCandidate(hit: IndexerResult): boolean {
  if (hit.matchScore < 40) return false;
  if (SINGLE_SCENE_REGEX.test(hit.title)) return false;
  if (hit.sizeBytes > 0 && hit.sizeBytes < MIN_FULL_MOVIE_BYTES) return false;
  return true;
}

export interface VerifiedMovieRecord {
  id: string;
  preview: MetaPreview;
  date?: string;
  streamSource: 'easynews' | 'torbox';
  verifiedAt: number;
}

export interface VerifiedMoviesLibrary {
  movies: VerifiedMovieRecord[];
  rejectedIds: Record<string, number>;
  nextPage: number;
  updatedAt: number;
}

export function emptyVerifiedMoviesLibrary(): VerifiedMoviesLibrary {
  return { movies: [], rejectedIds: {}, nextPage: 1, updatedAt: 0 };
}

export async function loadVerifiedMovies(kv?: KVNamespace): Promise<VerifiedMoviesLibrary> {
  if (!kv) return emptyVerifiedMoviesLibrary();
  try {
    const raw = (await kv.get(MOVIES_LIBRARY_KEY, 'json')) as Partial<VerifiedMoviesLibrary> | null;
    if (!raw || typeof raw !== 'object') return emptyVerifiedMoviesLibrary();
    return {
      movies: Array.isArray(raw.movies) ? raw.movies : [],
      rejectedIds: raw.rejectedIds && typeof raw.rejectedIds === 'object' ? raw.rejectedIds : {},
      nextPage: typeof raw.nextPage === 'number' && raw.nextPage >= 1 ? raw.nextPage : 1,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    };
  } catch {
    return emptyVerifiedMoviesLibrary();
  }
}

export async function saveVerifiedMovies(
  kv: KVNamespace | undefined,
  lib: VerifiedMoviesLibrary
): Promise<void> {
  if (!kv) return;
  try {
    lib.updatedAt = Date.now();
    await kv.put(MOVIES_LIBRARY_KEY, JSON.stringify(lib));
  } catch {
    // Non-fatal
  }
}

export function selectVerifiedMovies(
  lib: VerifiedMoviesLibrary,
  page = 1,
  pageSize = HUB_PAGE_SIZE
): MetaPreview[] {
  if (lib.movies.length === 0) return [];
  const shuffled = rotateShuffle(lib.movies, 30_000, 109);
  const start = (page - 1) * pageSize;
  return shuffled.slice(start, start + pageSize).map((m) => m.preview);
}

export interface MovieHarvestResult {
  added: number;
  rejected: number;
  probed: number;
  totalVerified: number;
  nextPage: number;
  rawFetched?: number;
  error?: string;
}

/**
 * Background harvester for Full DVD Movies (Score on ThePornDB -> verified instant-playable on Easynews LAX / TorBox).
 */
export async function runMovieHarvest(
  config: ResolvedConfig,
  kv: KVNamespace | undefined,
  opts: { maxProbes?: number; siteId?: string } = {}
): Promise<MovieHarvestResult> {
  const maxProbes = opts.maxProbes ?? 12;
  const siteId = opts.siteId ?? SCORE_TPDB_SITE_ID;
  const lib = await loadVerifiedMovies(kv);

  const tpdb = new TpdbClient(config.tpdbBaseUrl, config.tpdbApiKey);
  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorbox = Boolean(config.enableTorrents && torbox.isConfigured);

  if (!kv || !tpdb.isConfigured || (!useEasynews && !useTorbox)) {
    return {
      added: 0,
      rejected: 0,
      probed: 0,
      totalVerified: lib.movies.length,
      nextPage: lib.nextPage,
      error: !tpdb.isConfigured ? 'tpdb_unconfigured' : 'missing_kv_or_providers',
    };
  }

  const now = Date.now();
  const cleanRejected: Record<string, number> = {};
  for (const [id, ts] of Object.entries(lib.rejectedIds)) {
    if (now - ts < REJECT_TTL_MS) cleanRejected[id] = ts;
  }
  lib.rejectedIds = cleanRejected;

  const existingIds = new Set(lib.movies.map((m) => m.id));
  const toProbe: Array<{ item: NormalizedMediaItem; addonId: string; queries: string[] }> = [];
  let page = lib.nextPage;
  let rawFetched = 0;
  let lastError: string | undefined;

  for (let hop = 0; hop < 3 && toProbe.length < maxProbes; hop++) {
    let rawPage: NormalizedMediaItem[] = [];
    try {
      rawPage = await tpdb.listMovies({ page, perPage: 50, siteId });
      rawFetched += rawPage.length;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      break;
    }

    const reachedEnd = rawPage.length < 50;
    for (const item of rawPage) {
      if (toProbe.length >= maxProbes) break;
      if (!isAllowedMediaItem(item, config.contentFilter, { minYear: 2008 })) continue;
      const addonId = buildAddonId(item.source, item.kind, item.id);
      if (existingIds.has(addonId) || lib.rejectedIds[addonId]) continue;

      const { wave1, wave2 } = buildSearchQueryWaves(item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length === 0) continue;

      existingIds.add(addonId);
      toProbe.push({ item, addonId, queries });
    }

    page = reachedEnd || page >= 15 ? 1 : page + 1;
    if (rawPage.length === 0) break;
  }

  let added = 0;
  let rejected = 0;
  const newlyVerified: VerifiedMovieRecord[] = [];
  const easynewsMisses: typeof toProbe = [];

  if (useEasynews && toProbe.length > 0) {
    const BATCH_SIZE = 5;
    const TIMEOUT_MS = 4500;
    for (let i = 0; i < toProbe.length; i += BATCH_SIZE) {
      const batch = toProbe.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (entry) => {
          let timedOut = false;
          for (const q of entry.queries) {
            const t0 = Date.now();
            const hits = await searchEasynews({
              username: config.easynewsUsername,
              password: config.easynewsPassword,
              query: q,
              mediaItem: entry.item,
              timeoutMs: TIMEOUT_MS,
            }).catch(() => {
              timedOut = true;
              return [];
            });
            if (hits.some(isFullMovieCandidate)) {
              return { entry, ok: true, timedOut: false };
            }
            if (Date.now() - t0 >= TIMEOUT_MS - 150) {
              timedOut = true;
              break;
            }
          }
          return { entry, ok: false, timedOut };
        })
      );

      for (const { entry, ok, timedOut } of results) {
        if (ok) {
          newlyVerified.push({
            id: entry.addonId,
            preview: mediaItemToMetaPreview(entry.item),
            date: entry.item.date,
            streamSource: 'easynews',
            verifiedAt: now,
          });
          added++;
        } else if (!timedOut) {
          easynewsMisses.push(entry);
        }
      }
    }
  } else {
    easynewsMisses.push(...toProbe);
  }

  // Wave B: Check Knaben + batched TorBox cache for Easynews misses
  if (useTorbox && easynewsMisses.length > 0) {
    const targets = easynewsMisses.slice(0, 6);
    const rest = easynewsMisses.slice(6);

    const torrentLists = await Promise.all(
      targets.map(async (entry) => {
        const hits = await searchKnaben(entry.queries[0], entry.item).catch(() => []);
        const validHashes = hits
          .filter((h) => isFullMovieCandidate(h) && h.infoHash)
          .map((h) => h.infoHash!.toLowerCase());
        return { entry, validHashes };
      })
    );

    const allHashes = torrentLists.flatMap((t) => t.validHashes);
    const cachedHashes =
      allHashes.length > 0
        ? await torbox.checkTorrentCached(allHashes).catch(() => new Set<string>())
        : new Set<string>();

    for (const { entry, validHashes } of torrentLists) {
      if (validHashes.some((h) => cachedHashes.has(h))) {
        newlyVerified.push({
          id: entry.addonId,
          preview: mediaItemToMetaPreview(entry.item),
          date: entry.item.date,
          streamSource: 'torbox',
          verifiedAt: now,
        });
        added++;
      } else {
        lib.rejectedIds[entry.addonId] = now;
        rejected++;
      }
    }
    for (const entry of rest) {
      lib.rejectedIds[entry.addonId] = now;
      rejected++;
    }
  } else {
    for (const entry of easynewsMisses) {
      lib.rejectedIds[entry.addonId] = now;
      rejected++;
    }
  }

  const seen = new Set<string>();
  const merged: VerifiedMovieRecord[] = [];
  for (const m of [...newlyVerified, ...lib.movies]) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      merged.push(m);
    }
  }
  lib.movies = merged.slice(0, MAX_VERIFIED_MOVIES);
  lib.nextPage = page;
  await saveVerifiedMovies(kv, lib);

  return {
    added,
    rejected,
    probed: toProbe.length,
    totalVerified: lib.movies.length,
    nextPage: page,
    rawFetched,
    ...(lastError ? { error: lastError } : {}),
  };
}

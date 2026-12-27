import { TorBoxClient } from '../debrid/torbox';
import { searchEasynews } from '../indexers/easynews';
import { buildSearchQueryWaves, getMinMatchScore } from '../indexers/queryBuilder';
import { searchKnaben } from '../indexers/torrents';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';

const CACHE_BASE = 'https://cache.nuvio-adult-addon.local/v2-playable/';
const PLAYABLE_TTL_SECONDS = 86400; // 24h cache for confirmed instant-playable scenes
const MISS_TTL_SECONDS = 14400; // 4h cache for confirmed unplayable scenes

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default ?? null : null;
  } catch {
    return null;
  }
}

async function readCachedPlayable(sceneKey: string): Promise<boolean | null> {
  const cache = getEdgeCache();
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(`${CACHE_BASE}${encodeURIComponent(sceneKey)}`));
    if (!res) return null;
    const data = (await res.json()) as { playable?: boolean };
    return typeof data.playable === 'boolean' ? data.playable : null;
  } catch {
    return null;
  }
}

async function writeCachedPlayable(sceneKey: string, playable: boolean): Promise<void> {
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    const ttl = playable ? PLAYABLE_TTL_SECONDS : MISS_TTL_SECONDS;
    const res = new Response(JSON.stringify({ playable }), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${ttl}`,
      },
    });
    await cache.put(new Request(`${CACHE_BASE}${encodeURIComponent(sceneKey)}`), res);
  } catch {
    // Non-fatal
  }
}

interface ProbeEntry {
  item: NormalizedMediaItem;
  key: string;
  queries: string[];
}

/**
 * Filters a list of candidate scenes down to ONLY those verified to have an instant-playable
 * Easynews direct stream or TorBox cached torrent. Uses Cloudflare Edge Cache per scene
 * (24h TTL for playable hits) and batches probes at concurrency 6 so Easynews never throttles.
 */
export async function filterInstantPlayableScenes(
  items: NormalizedMediaItem[],
  config: ResolvedConfig,
  opts: { maxProbes?: number; limit?: number } = {}
): Promise<NormalizedMediaItem[]> {
  const limit = opts.limit ?? 25;
  const maxProbes = opts.maxProbes ?? 12;

  const useEasynews = Boolean(
    config.enableEasynews && config.easynewsUsername && config.easynewsPassword
  );
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const useTorboxCache = Boolean(config.enableTorrents && torbox.isConfigured);

  // If no instant stream providers are configured (e.g. unit tests), pass through unchanged
  if (!useEasynews && !useTorboxCache) {
    return items.slice(0, limit);
  }

  // 1. Check per-scene edge cache for all candidates (0 external subrequests)
  const cacheChecks = await Promise.all(
    items.map(async (item) => ({
      item,
      key: `${item.source}:${item.kind}:${item.id}`,
      cached: await readCachedPlayable(`${item.source}:${item.kind}:${item.id}`),
    }))
  );

  const playableIds = new Set<string>();
  const toProbe: ProbeEntry[] = [];

  for (const entry of cacheChecks) {
    if (entry.cached === true) {
      playableIds.add(entry.key);
    } else if (entry.cached === null && toProbe.length < maxProbes) {
      const { wave1, wave2 } = buildSearchQueryWaves(entry.item);
      const queries = [...wave1, ...wave2].slice(0, 2);
      if (queries.length > 0) {
        toProbe.push({ item: entry.item, key: entry.key, queries });
      }
    }
  }

  // Fast path: already have enough cached playable scenes
  if (playableIds.size >= limit || toProbe.length === 0) {
    return items
      .filter((item) => playableIds.has(`${item.source}:${item.kind}:${item.id}`))
      .slice(0, limit);
  }

  // 2. Wave A: Controlled Easynews probes (batches of 6, 4500ms timeout, never cache timeouts as false)
  const confirmedEasynewsMisses: ProbeEntry[] = [];
  const cacheWrites: Array<Promise<void>> = [];

  if (useEasynews) {
    const BATCH_SIZE = 6;
    const TIMEOUT_MS = 4500;
    for (let i = 0; i < toProbe.length; i += BATCH_SIZE) {
      const batch = toProbe.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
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
            if (hits.some((h) => h.matchScore >= getMinMatchScore(entry.item) && !h.isCompilation)) {
              return { entry, hasInstant: true, timedOut: false };
            }
            if (Date.now() - t0 >= TIMEOUT_MS - 150) {
              timedOut = true;
              break;
            }
          }
          return { entry, hasInstant: false, timedOut };
        })
      );

      for (const { entry, hasInstant, timedOut } of batchResults) {
        if (hasInstant) {
          playableIds.add(entry.key);
          cacheWrites.push(writeCachedPlayable(entry.key, true));
        } else if (!timedOut) {
          confirmedEasynewsMisses.push(entry);
        }
      }
    }
  } else {
    confirmedEasynewsMisses.push(...toProbe);
  }

  // 3. Wave B: For up to 6 confirmed Easynews misses, check Knaben + ONE batched TorBox cache check
  const debridTargets = useTorboxCache ? confirmedEasynewsMisses.slice(0, 6) : [];
  const unprobedMissed = useTorboxCache
    ? confirmedEasynewsMisses.slice(6)
    : confirmedEasynewsMisses;

  if (debridTargets.length > 0) {
    const torrentLists = await Promise.all(
      debridTargets.map(async (entry) => {
        const hits = await searchKnaben(entry.queries[0], entry.item).catch(() => []);
        const validHashes = hits
          .filter((h) => h.matchScore >= getMinMatchScore(entry.item) && !h.isCompilation && h.infoHash)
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
      const isCached = validHashes.some((h) => cachedHashes.has(h));
      if (isCached) {
        playableIds.add(entry.key);
      }
      cacheWrites.push(writeCachedPlayable(entry.key, isCached));
    }
  }

  // Cache confirmed misses (never timeouts)
  for (const entry of unprobedMissed) {
    cacheWrites.push(writeCachedPlayable(entry.key, false));
  }

  if (cacheWrites.length > 0) {
    await Promise.all(cacheWrites);
  }

  // Return ONLY verified instant-playable scenes in their original personalized ranking order
  return items
    .filter((item) => playableIds.has(`${item.source}:${item.kind}:${item.id}`))
    .slice(0, limit);
}

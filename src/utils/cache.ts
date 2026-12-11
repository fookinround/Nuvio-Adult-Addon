/**
 * Lightweight wrapper around Cloudflare Workers `caches.default`.
 * Falls back cleanly to a direct compute call in Node.js / Vitest environments.
 */
export async function withEdgeCache<T>(
  cacheKey: string,
  ttlSeconds: number,
  compute: () => Promise<T>
): Promise<T> {
  const cacheStorage = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }) : undefined;
  const cache = cacheStorage?.default;

  if (!cache || ttlSeconds <= 0) {
    return compute();
  }

  const req = new Request(`https://cache.nuvio-adult-addon.internal/${encodeURIComponent(cacheKey)}`);
  try {
    const hit = await cache.match(req);
    if (hit) {
      return (await hit.json()) as T;
    }
  } catch {
    // Ignore cache read failures
  }

  const value = await compute();

  try {
    const res = new Response(JSON.stringify(value), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${ttlSeconds}`,
      },
    });
    await cache.put(req, res);
  } catch {
    // Ignore cache write failures
  }

  return value;
}

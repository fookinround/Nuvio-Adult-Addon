#!/usr/bin/env node
/**
 * Post-deploy live verifier: asserts Easynews is strictly locked to LAX (US West)
 * and TorBox Cached ranks #1 ahead of Easynews whenever both are present.
 */
const WORKER_BASE = process.env.WORKER_BASE;
const ACCESS_TOKEN = process.env.ADDON_ACCESS_TOKEN;

if (!WORKER_BASE || !ACCESS_TOKEN) {
  console.error('Set WORKER_BASE and ADDON_ACCESS_TOKEN env vars to run verify:lax');
  process.exit(1);
}

async function main() {
  // 1. Verify /health reports easynewsFarm === 'lax'
  const health = await fetch(`${WORKER_BASE}/health`).then((r) => r.json());
  if (health.easynewsFarm !== 'lax') {
    throw new Error(`FAIL: /health easynewsFarm="${health.easynewsFarm}" (expected "lax")`);
  }
  console.log('✓ /health reports easynewsFarm="lax"');

  // 2. Check live streams & Easynews 302 redirect host
  const catalog = await fetch(
    `${WORKER_BASE}/${ACCESS_TOKEN}/catalog/movie/stash-popular-scenes.json`
  ).then((r) => r.json());
  const metas = (catalog.metas || []).slice(0, 6);
  if (metas.length === 0) {
    throw new Error('FAIL: stash-popular-scenes returned 0 items');
  }

  let verifiedLaxCount = 0;
  let verifiedTorboxFirst = 0;

  for (const m of metas) {
    const s = await fetch(
      `${WORKER_BASE}/${ACCESS_TOKEN}/stream/movie/${encodeURIComponent(m.id)}.json`
    ).then((r) => r.json());
    const streams = s.streams || [];
    const firstTbIdx = streams.findIndex((x) => x.name.includes('TorBox'));
    const firstEnIdx = streams.findIndex((x) => x.name.includes('Easynews'));

    if (firstTbIdx !== -1 && firstEnIdx !== -1) {
      if (firstTbIdx > firstEnIdx) {
        throw new Error(
          `FAIL: Easynews (idx ${firstEnIdx}) ranked ahead of TorBox Cached (idx ${firstTbIdx}) on "${m.name}"`
        );
      }
      verifiedTorboxFirst++;
    }

    if (firstEnIdx !== -1 && verifiedLaxCount < 2) {
      const res = await fetch(streams[firstEnIdx].url, { redirect: 'manual' });
      const loc = res.headers.get('location') || '';
      const host = loc ? new URL(loc).hostname : '';
      if (res.status !== 302 || !/^lax-dl-\d+\.easynews\.com$/i.test(host)) {
        throw new Error(
          `FAIL: Easynews resolved to status=${res.status} host="${host}" (expected 302 -> lax-dl-*.easynews.com)`
        );
      }
      console.log(`✓ Easynews LAX verified: ${res.status} -> ${host} ("${m.name.slice(0, 35)}")`);
      verifiedLaxCount++;
    }

    if (verifiedLaxCount >= 2 && verifiedTorboxFirst >= 1) break;
  }

  if (verifiedLaxCount === 0) {
    throw new Error('FAIL: Could not find any Easynews stream to verify LAX redirect');
  }
  console.log(
    `PASS: Easynews locked to LAX (${verifiedLaxCount} checked), TorBox #1 ordering verified (${verifiedTorboxFirst} checked).`
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

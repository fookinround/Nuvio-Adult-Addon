import { TorBoxClient } from '../debrid/torbox';
import { EASYNEWS_PINNED_FARM } from '../indexers/easynews';
import { getConfiguredNewznabIndexers, searchNewznab } from '../indexers/newznab';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';
import { loadVerifiedLibrary } from '../utils/library';
import { loadVerifiedMovies } from '../utils/moviesLibrary';
import { loadPlayableIndex } from '../utils/playableIndex';
import { loadTasteProfile } from '../utils/profile';

export async function buildDashboardData(config: ResolvedConfig, kv?: KVNamespace) {
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);
  const [profile, sceneLib, moviesLib, playableIdx, cloudItems] = await Promise.all([
    loadTasteProfile(kv),
    loadVerifiedLibrary(kv),
    loadVerifiedMovies(kv),
    loadPlayableIndex(kv),
    torbox.isConfigured ? torbox.getMyCloudItems().catch(() => []) : Promise.resolve([]),
  ]);

  const indexers = getConfiguredNewznabIndexers(config).map((i) => i.name);

  return {
    ok: true,
    version: '3.0.0',
    easynewsFarm: EASYNEWS_PINNED_FARM,
    netflixCleanMode: config.netflixCleanMode,
    indexers,
    stats: {
      totalScenes: sceneLib.scenes.length,
      totalMovies: moviesLib.movies.length,
      indexedPlayable: Object.keys(playableIdx.entries).length,
      torboxCloudReady: cloudItems.length,
      torboxPendingScenes: sceneLib.pendingCache.length,
      torboxPendingMovies: moviesLib.pendingCache.length,
      dailySceneCached: sceneLib.dailyCacheCount.count,
      dailyMovieCached: moviesLib.dailyCacheCount,
      myListCount: (profile.myList || []).length,
      hiddenCount: (profile.hiddenIds || []).length,
      wantlistCount: (profile.wantlist || []).length,
    },
    myList: (profile.myList || []).slice(0, 40),
    recentWatched: (profile.recentWatched || []).slice(0, 20),
    wantlist: (profile.wantlist || []).slice(0, 40),
    cloudSample: cloudItems.slice(0, 15).map((c) => ({
      id: c.id,
      protocol: c.protocol,
      name: c.name,
      sizeGb: Number(((c.sizeBytes || 0) / 1024 ** 3).toFixed(2)),
    })),
  };
}

export async function searchNewznabForDashboard(
  config: ResolvedConfig,
  query: string
): Promise<Array<{ indexer: string; title: string; downloadUrl: string; sizeGb: number; resolution: string }>> {
  const q = query.trim();
  if (q.length < 3) return [];
  const indexers = getConfiguredNewznabIndexers(config);
  if (indexers.length === 0) return [];

  const syntheticItem: NormalizedMediaItem = {
    id: 'dash-search',
    source: 'nzb',
    kind: 'movie',
    title: q,
    performers: [],
    tags: [],
  };
  const batches = await Promise.all(
    indexers.map((idx) => searchNewznab(idx, q, syntheticItem, 5000).catch(() => []))
  );
  return batches
    .flat()
    .filter((r) => Boolean(r.downloadUrl))
    .slice(0, 20)
    .map((r) => ({
      indexer: r.indexer,
      title: r.title,
      downloadUrl: r.downloadUrl!,
      sizeGb: Number(((r.sizeBytes || 0) / 1024 ** 3).toFixed(2)),
      resolution: r.resolution,
    }));
}

export function renderDashboardPage(config: ResolvedConfig, prefix: string): string {
  const safeName = config.addonName.replace(/[<>&"]/g, '');
  const apiBase = prefix ? `/${prefix}` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="${safeName}" />
  <title>${safeName} — Control Center</title>
  <style>
    :root { --bg:#090a0f; --card:#141720; --line:#232838; --text:#f1f5f9; --muted:#94a3b8; --accent:#e50914; --ok:#10b981; --warn:#f59e0b; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display",Roboto,sans-serif; background:var(--bg); color:var(--text); padding:1.25rem 1rem 3rem; }
    .wrap { max-width:980px; margin:0 auto; }
    header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.75rem; margin-bottom:1.25rem; }
    h1 { margin:0; font-size:1.5rem; letter-spacing:-.02em; }
    .pill { font-size:.75rem; font-weight:700; padding:.2rem .6rem; border-radius:999px; background:#1c2130; border:1px solid var(--line); color:var(--ok); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(145px,1fr)); gap:.75rem; margin-bottom:1.25rem; }
    .stat { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:.9rem 1rem; }
    .stat .val { font-size:1.45rem; font-weight:800; }
    .stat .lbl { font-size:.78rem; color:var(--muted); margin-top:.15rem; }
    .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:1.1rem 1.25rem; margin-bottom:1.15rem; }
    .card h2 { margin:0 0 .85rem; font-size:1.05rem; }
    .row { display:flex; gap:.6rem; flex-wrap:wrap; }
    input[type="text"] { flex:1; min-width:200px; background:#0d1018; border:1px solid var(--line); color:var(--text); border-radius:9px; padding:.65rem .85rem; font-size:.95rem; }
    button { background:var(--accent); color:#fff; border:none; border-radius:9px; padding:.6rem 1rem; font-size:.88rem; font-weight:700; cursor:pointer; }
    button.sec { background:#232838; color:var(--text); }
    button.ok { background:#065f46; }
    .list { display:flex; flex-direction:column; gap:.55rem; margin-top:.75rem; }
    .item { display:flex; align-items:center; justify-content:space-between; gap:.75rem; background:#0e111a; border:1px solid var(--line); border-radius:10px; padding:.65rem .8rem; }
    .item-meta { min-width:0; }
    .item-title { font-size:.9rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:540px; }
    .item-sub { font-size:.76rem; color:var(--muted); margin-top:.15rem; }
    .item-actions { display:flex; gap:.4rem; flex-shrink:0; }
    .toast { position:fixed; bottom:1.25rem; left:50%; transform:translateX(-50%); background:#1e293b; border:1px solid #334155; color:#fff; padding:.55rem 1rem; border-radius:999px; font-size:.85rem; display:none; z-index:99; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${safeName} <span style="color:var(--accent)">Control Center</span></h1>
      <span class="pill" id="healthPill">Easynews LAX • TorBox Pro • v3.0</span>
    </header>

    <div class="grid" id="statsGrid"></div>

    <div class="card">
      <h2>🔍 Search &amp; Pre-Cache NZB to TorBox Pro</h2>
      <div class="row">
        <input type="text" id="nzbQuery" placeholder="e.g. MILF Jugs 8 or MatureNL 2025..." />
        <button id="searchBtn">Search Usenet</button>
      </div>
      <div class="list" id="searchResults"></div>
    </div>

    <div class="card">
      <h2>❤️ My List (Protected from 30-day TorBox expiry)</h2>
      <div class="list" id="myList"></div>
    </div>

    <div class="card">
      <h2>🕒 Recently Watched</h2>
      <div class="list" id="recentList"></div>
    </div>

    <div class="card">
      <h2>🎯 Wantlist (Auto-Hunted Every 15m by Reverse Usenet Radar)</h2>
      <div class="list" id="wantlist"></div>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const API = ${JSON.stringify(apiBase)};
    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 2400);
    }
    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    async function load() {
      const res = await fetch(API + '/api/dashboard-data');
      const d = await res.json();
      if (!d.ok) return;
      const s = d.stats;
      document.getElementById('statsGrid').innerHTML = [
        ['Verified Scenes', s.totalScenes],
        ['Full Movies', s.totalMovies],
        ['Ready in Cloud', s.torboxCloudReady],
        ['Indexed Fast-Play', s.indexedPlayable],
        ['My List', s.myListCount],
        ['Wantlist', s.wantlistCount],
      ].map(([l, v]) => '<div class="stat"><div class="val">' + esc(v) + '</div><div class="lbl">' + esc(l) + '</div></div>').join('');

      document.getElementById('myList').innerHTML = (d.myList || []).length
        ? d.myList.map(m => '<div class="item"><div class="item-meta"><div class="item-title">' + esc(m.name) + '</div><div class="item-sub">' + esc(m.id) + '</div></div><div class="item-actions"><button class="sec" onclick="unlike(\\'' + esc(m.id) + '\\')">Remove</button></div></div>').join('')
        : '<div class="item-sub">Tap ❤️ Like on any Recently Watched item below to pin it to My List.</div>';

      document.getElementById('recentList').innerHTML = (d.recentWatched || []).length
        ? d.recentWatched.map(m => '<div class="item"><div class="item-meta"><div class="item-title">' + esc(m.name) + '</div><div class="item-sub">' + esc(m.id) + '</div></div><div class="item-actions"><button class="ok" onclick=\\'likeItem(' + JSON.stringify(JSON.stringify({id:m.id,type:m.type,name:m.name,poster:m.poster,posterShape:m.posterShape,background:m.background,description:m.description,genres:m.genres,releaseInfo:m.releaseInfo})) + ')\\'>❤️ Like</button><button class="sec" onclick="hideItem(\\'' + esc(m.id) + '\\')">👎 Hide</button></div></div>').join('')
        : '<div class="item-sub">No recent watches yet.</div>';

      document.getElementById('wantlist').innerHTML = (d.wantlist || []).length
        ? d.wantlist.map(w => '<div class="item"><div class="item-meta"><div class="item-title">' + esc(w.title) + '</div><div class="item-sub">' + esc(w.kind) + (w.studioName ? ' · ' + esc(w.studioName) : '') + '</div></div><div class="item-actions"><button class="sec" onclick="delWant(\\'' + esc(w.id) + '\\')">Remove</button></div></div>').join('')
        : '<div class="item-sub">Empty — 0-stream items you open in Nuvio are auto-added here.</div>';
    }
    async function likeItem(jsonStr) {
      await fetch(API + '/api/like', { method:'POST', headers:{'Content-Type':'application/json'}, body: jsonStr });
      toast('Saved to ❤️ My List');
      load();
    }
    async function unlike(id) {
      await fetch(API + '/api/like', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id, remove: true }) });
      toast('Removed from My List');
      load();
    }
    async function hideItem(id) {
      await fetch(API + '/api/hide', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id, evictStream: true }) });
      toast('Hidden & evicted cached stream');
      load();
    }
    async function delWant(id) {
      await fetch(API + '/api/wantlist', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id, remove: true }) });
      toast('Removed from Wantlist');
      load();
    }
    document.getElementById('searchBtn').addEventListener('click', async () => {
      const q = document.getElementById('nzbQuery').value.trim();
      if (q.length < 3) return;
      const box = document.getElementById('searchResults');
      box.innerHTML = '<div class="item-sub">Searching NZBFinder + NinjaCentral...</div>';
      const res = await fetch(API + '/api/search?q=' + encodeURIComponent(q));
      const d = await res.json();
      const items = d.results || [];
      box.innerHTML = items.length
        ? items.map(r => '<div class="item"><div class="item-meta"><div class="item-title">' + esc(r.title) + '</div><div class="item-sub">' + esc(r.indexer) + ' · ' + esc(r.resolution) + ' · ' + esc(r.sizeGb) + ' GB</div></div><div class="item-actions"><button onclick=\\'precache(' + JSON.stringify(JSON.stringify({url:r.downloadUrl,title:r.title})) + ')\\'>⚡ Queue</button></div></div>').join('')
        : '<div class="item-sub">No matching NZBs found.</div>';
    });
    async function precache(jsonStr) {
      const res = await fetch(API + '/api/precache', { method:'POST', headers:{'Content-Type':'application/json'}, body: jsonStr });
      const d = await res.json();
      toast(d.ok ? 'Queued on TorBox Pro (id ' + d.torboxId + ')' : ('Error: ' + (d.error || 'failed')));
      load();
    }
    load();
  </script>
</body>
</html>`;
}

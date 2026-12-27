import { TorBoxClient } from '../debrid/torbox';
import { EASYNEWS_PINNED_FARM } from '../indexers/easynews';
import { fetchLatestNewznabFeed, getConfiguredNewznabIndexers } from '../indexers/newznab';
import { parseReleaseInfo } from '../indexers/queryBuilder';
import { searchKnaben, searchSolidtorrents, searchTorrentsCsv } from '../indexers/torrents';
import type { ResolvedConfig } from '../types/config';
import type { NormalizedMediaItem } from '../types/metadata';
import { loadVerifiedLibrary } from '../utils/library';
import { loadVerifiedMovies } from '../utils/moviesLibrary';
import { loadPlayableIndex } from '../utils/playableIndex';
import { loadTasteProfile } from '../utils/profile';

export interface DashboardSearchResult {
  protocol: 'usenet' | 'torrent';
  indexer: string;
  title: string;
  downloadUrl?: string;
  magnetUrl?: string;
  sizeBytes: number;
  sizeGb: number;
  resolution: '2160p' | '1080p' | '720p' | 'SD';
  container: 'mp4' | 'mkv' | 'other';
  pubDate?: string;
  isScene: boolean;
  isMovie: boolean;
  inCloud: boolean;
  matchScore: number;
}

const MIN_RESULT_BYTES = 15 * 1024 * 1024;
const SCENE_DATE_REGEX = /\b\d{2,4}[.\-_]\d{2}[.\-_]\d{2}\b/;

function normalizeSearchText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]?\.?/g, (m) => m.replace(/\./g, ''))
    .replace(/['’`]/g, '')
    .replace(/[._\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitCamel(str: string): string {
  return str.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
}

function normalizeArticle(str: string): string {
  return str.replace(
    /^(.+?),\s+(the|a|an)(\s+(?:vol\.?|volume|#)?\s*(?:\d+|[ivx]+))?$/i,
    (_m, main: string, art: string, suf?: string) => `${art} ${main}${suf ?? ''}`
  );
}

/**
 * Generates up to 2 forgiving query variants for human free-text searches.
 */
export function expandDashboardSearchQueries(rawQuery: string): string[] {
  const clean = normalizeSearchText(normalizeArticle(rawQuery));
  if (clean.length < 2) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (q: string) => {
    const t = q.replace(/\s+/g, ' ').trim();
    const k = t.toLowerCase();
    if (t.length >= 2 && !seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  };

  push(clean);

  // Split camelCase studio names (e.g. "MatureNL Nina" -> "Mature NL Nina")
  const spaced = splitCamel(rawQuery);
  if (spaced) push(normalizeSearchText(spaced));

  // Pad/unpad single-digit trailing volume numbers (e.g. "MILF Jugs 8" <-> "MILF Jugs 08")
  const paddedMatch = clean.match(/^(.*?)\s+0?(\d)$/);
  if (paddedMatch) {
    const base = paddedMatch[1].trim();
    const d = paddedMatch[2];
    if (base.length >= 3) {
      push(`${base} 0${d}`);
      push(`${base} ${d}`);
    }
  }

  return out.slice(0, 2);
}

function computeHumanRelevance(title: string, rawQuery: string): number {
  const normQuery = normalizeSearchText(rawQuery).toLowerCase();
  const queryTokens = normQuery
    .split(/\s+/)
    .filter((w) => w.length >= 2 || /^\d+$/.test(w));
  if (queryTokens.length === 0) return 0;

  const normTitle = normalizeSearchText(title).toLowerCase();
  const titleWords = normTitle.split(/\s+/).filter(Boolean);
  const titleWordSet = new Set(titleWords);
  const compactTitle = normTitle.replace(/\s+/g, '');

  let hits = 0;
  for (const qt of queryTokens) {
    const normQt = /^\d+$/.test(qt) ? qt.replace(/^0+(\d+)$/, '$1') : qt;
    if (
      titleWordSet.has(qt) ||
      titleWordSet.has(normQt) ||
      (normQt.length >= 1 && /^\d+$/.test(normQt) && titleWordSet.has(`0${normQt}`))
    ) {
      hits += 1;
    } else if (
      qt.length >= 3 &&
      titleWords.some((tw) => tw.startsWith(qt) || (qt.startsWith(tw) && tw.length >= 3))
    ) {
      hits += 0.8;
    } else if (qt.length >= 4 && compactTitle.includes(qt)) {
      hits += 0.7;
    }
  }

  // Also credit compact full-query substring (e.g. "mature nl" matching "MatureNL")
  const compactQuery = normQuery.replace(/\s+/g, '');
  if (compactQuery.length >= 5 && compactTitle.includes(compactQuery)) {
    hits = Math.max(hits, queryTokens.length);
  }

  return Math.round((hits / queryTokens.length) * 100);
}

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

/**
 * Forgiving, human-friendly interactive Usenet + Torrent search for the Control Center PWA.
 * Uses raw Newznab feeds (never the strict automated movie matcher) so partial queries
 * like "MILF Jugs", "MatureNL Nina", or "M.I.L.F. Jugs 8" return all matching volumes & scenes,
 * plus public torrent results (Knaben, Torrents-CSV, SolidTorrents) as reliable backups.
 */
export async function searchNewznabForDashboard(
  config: ResolvedConfig,
  query: string
): Promise<DashboardSearchResult[]> {
  const rawQuery = query.trim();
  if (rawQuery.length < 2) return [];
  const indexers = getConfiguredNewznabIndexers(config);
  const variants = expandDashboardSearchQueries(rawQuery);
  const primaryQuery = variants[0] || rawQuery;
  const torbox = new TorBoxClient(config.torboxBaseUrl, config.torboxApiKey);

  const syntheticForTorrents: NormalizedMediaItem = {
    id: 'dash-torrent',
    source: 'nzb',
    kind: 'movie',
    title: primaryQuery,
    performers: [],
    tags: [],
  };

  const [cloudItems, nzbBatches, knabenHits, csvHits, solidHits] = await Promise.all([
    torbox.isConfigured ? torbox.getMyCloudItems().catch(() => []) : Promise.resolve([]),
    // Send 1 primary query per Newznab indexer to avoid tripping per-minute 429 burst caps
    Promise.all(
      indexers.map((idx) =>
        fetchLatestNewznabFeed(idx, {
          query: primaryQuery,
          categories: idx.categories || '6000',
          limit: 40,
          timeoutMs: 6000,
          bypassCooldown: true,
        }).catch(() => [])
      )
    ),
    searchKnaben(primaryQuery, syntheticForTorrents, 4500).catch(() => []),
    searchTorrentsCsv(primaryQuery, syntheticForTorrents, 4500).catch(() => []),
    searchSolidtorrents(primaryQuery, syntheticForTorrents, 4500).catch(() => []),
  ]);

  const cloudKeys = new Set(
    cloudItems
      .map((c) => normalizeSearchText(c.name).toLowerCase().replace(/\s+/g, ''))
      .filter((s) => s.length >= 10)
  );

  const deduped = new Map<string, DashboardSearchResult>();

  const considerItem = (item: {
    protocol: 'usenet' | 'torrent';
    indexer: string;
    title: string;
    downloadUrl?: string;
    magnetUrl?: string;
    sizeBytes: number;
    pubDate?: string;
  }) => {
    const title = item.title?.trim();
    if (!title) return;
    if (item.protocol === 'usenet' && !item.downloadUrl) return;
    if (item.protocol === 'torrent' && !item.magnetUrl) return;
    if (item.sizeBytes > 0 && item.sizeBytes < MIN_RESULT_BYTES) return;

    const info = parseReleaseInfo(title);
    if (info.isJunk) return;

    const matchScore = computeHumanRelevance(title, rawQuery);
    if (matchScore < 40) return;

    const compact = normalizeSearchText(title).toLowerCase().replace(/\s+/g, '');
    const inCloud =
      compact.length >= 10 &&
      (cloudKeys.has(compact) ||
        Array.from(cloudKeys).some(
          (ck) => ck.includes(compact.slice(0, 28)) || compact.includes(ck.slice(0, 28))
        ));

    const isScene = SCENE_DATE_REGEX.test(title);
    const isMovie = !isScene && (item.sizeBytes === 0 || item.sizeBytes >= 0.8 * 1024 ** 3);
    const dedupeKey = `${item.protocol}|${compact.slice(0, 48)}|${Math.round(item.sizeBytes / (50 * 1024 * 1024))}`;

    const candidate: DashboardSearchResult = {
      protocol: item.protocol,
      indexer: item.indexer,
      title,
      downloadUrl: item.downloadUrl,
      magnetUrl: item.magnetUrl,
      sizeBytes: item.sizeBytes,
      sizeGb: Number(((item.sizeBytes || 0) / 1024 ** 3).toFixed(2)),
      resolution: info.resolution,
      container: info.container,
      pubDate: item.pubDate ? item.pubDate.slice(0, 16) : undefined,
      isScene,
      isMovie,
      inCloud,
      matchScore,
    };

    const prev = deduped.get(dedupeKey);
    if (!prev || candidate.matchScore > prev.matchScore) {
      deduped.set(dedupeKey, candidate);
    }
  };

  for (const item of nzbBatches.flat()) {
    considerItem({
      protocol: 'usenet',
      indexer: item.indexer,
      title: item.title,
      downloadUrl: item.downloadUrl,
      sizeBytes: item.sizeBytes,
      pubDate: item.pubDate,
    });
  }

  for (const t of [...knabenHits, ...csvHits, ...solidHits]) {
    considerItem({
      protocol: 'torrent',
      indexer: t.indexer,
      title: t.title,
      magnetUrl: t.magnetUrl,
      sizeBytes: t.sizeBytes,
      pubDate: t.pubDate,
    });
  }

  const resRank: Record<DashboardSearchResult['resolution'], number> = {
    '1080p': 4,
    '2160p': 3,
    '720p': 2,
    SD: 1,
  };

  return Array.from(deduped.values())
    .sort((a, b) => {
      // 1. Relevance tier (buckets of 20)
      const tierDiff = Math.floor(b.matchScore / 20) - Math.floor(a.matchScore / 20);
      if (tierDiff !== 0) return tierDiff;
      // 2. Already in Cloud first
      const cloudDiff = Number(b.inCloud) - Number(a.inCloud);
      if (cloudDiff !== 0) return cloudDiff;
      // 3. MP4 fast-seek + 1080p/4K preference
      const aMp4 = a.container === 'mp4' ? 1 : 0;
      const bMp4 = b.container === 'mp4' ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      const rDiff = resRank[b.resolution] - resRank[a.resolution];
      if (rDiff !== 0) return rDiff;
      // 4. Newest upload date
      const tA = a.pubDate ? Date.parse(a.pubDate) || 0 : 0;
      const tB = b.pubDate ? Date.parse(b.pubDate) || 0 : 0;
      return tB - tA;
    })
    .slice(0, 40);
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
    :root { --bg:#090a0f; --card:#141720; --line:#232838; --text:#f1f5f9; --muted:#94a3b8; --accent:#e50914; --ok:#10b981; --warn:#f59e0b; --blue:#38bdf8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display",Roboto,sans-serif; background:var(--bg); color:var(--text); padding:1.25rem 1rem 3.5rem; }
    .wrap { max-width:980px; margin:0 auto; }
    header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.75rem; margin-bottom:1.1rem; }
    h1 { margin:0; font-size:1.5rem; letter-spacing:-.02em; }
    .pills { display:flex; gap:.4rem; flex-wrap:wrap; }
    .pill { font-size:.73rem; font-weight:700; padding:.22rem .6rem; border-radius:999px; background:#1c2130; border:1px solid var(--line); color:var(--ok); }
    .pill.muted { color:var(--muted); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(138px,1fr)); gap:.7rem; margin-bottom:1.1rem; }
    .stat { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:.85rem .95rem; }
    .stat .val { font-size:1.45rem; font-weight:800; }
    .stat .lbl { font-size:.76rem; color:var(--muted); margin-top:.12rem; }
    .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:1.05rem 1.2rem; margin-bottom:1.1rem; }
    .card h2 { margin:0 0 .8rem; font-size:1.02rem; }
    .row { display:flex; gap:.55rem; flex-wrap:wrap; align-items:center; }
    .chips { display:flex; gap:.4rem; flex-wrap:wrap; margin-top:.7rem; }
    .chip { background:#0d1018; border:1px solid var(--line); color:var(--muted); padding:.3rem .65rem; border-radius:999px; font-size:.78rem; font-weight:600; cursor:pointer; }
    .chip.active { background:#2b1116; border-color:var(--accent); color:#fff; }
    input[type="text"] { flex:1; min-width:200px; background:#0d1018; border:1px solid var(--line); color:var(--text); border-radius:9px; padding:.65rem .85rem; font-size:.95rem; }
    button { background:var(--accent); color:#fff; border:none; border-radius:9px; padding:.58rem .95rem; font-size:.86rem; font-weight:700; cursor:pointer; }
    button.sec { background:#232838; color:var(--text); }
    button.ok { background:#065f46; }
    button:disabled { opacity:.55; cursor:default; }
    .list { display:flex; flex-direction:column; gap:.55rem; margin-top:.75rem; }
    .item { display:flex; align-items:center; justify-content:space-between; gap:.75rem; background:#0e111a; border:1px solid var(--line); border-radius:10px; padding:.65rem .8rem; }
    .item-meta { min-width:0; }
    .item-title { font-size:.88rem; font-weight:600; word-break:break-word; }
    .item-sub { font-size:.75rem; color:var(--muted); margin-top:.2rem; display:flex; gap:.4rem; flex-wrap:wrap; align-items:center; }
    .badge { padding:.1rem .42rem; border-radius:5px; background:#1c2130; border:1px solid var(--line); color:#cbd5e1; font-size:.7rem; font-weight:700; }
    .badge.cloud { background:#064e3b; border-color:#059669; color:#a7f3d0; }
    .badge.res { background:#1e293b; color:var(--blue); }
    .item-actions { display:flex; gap:.4rem; flex-shrink:0; }
    .toast { position:fixed; bottom:1.25rem; left:50%; transform:translateX(-50%); background:#1e293b; border:1px solid #334155; color:#fff; padding:.55rem 1rem; border-radius:999px; font-size:.85rem; display:none; z-index:99; }
    details summary { cursor:pointer; color:var(--muted); font-size:.9rem; font-weight:600; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${safeName} <span style="color:var(--accent)">Control Center</span></h1>
      <div class="pills" id="healthPills">
        <span class="pill">Easynews LAX</span>
        <span class="pill">TorBox Pro</span>
        <span class="pill muted">v3.0</span>
      </div>
    </header>

    <div class="grid" id="statsGrid"></div>

    <div class="card">
      <h2>⚡ Quick Automation</h2>
      <div class="row">
        <button class="sec" id="btnOpenConnect">🚀 Upgrade Home → Cloud</button>
        <button class="sec" id="btnRadar">📡 Run Usenet Radar</button>
        <button class="sec" id="btnRetention">🧹 Run Retention Guard</button>
        <button class="sec" id="btnRefresh">↻ Refresh Stats</button>
      </div>
    </div>

    <div class="card">
      <h2>🔍 Forgiving NZB Search &amp; Pre-Cache</h2>
      <div class="row">
        <input type="text" id="nzbQuery" placeholder="Try: MILF Jugs, MatureNL Nina, Scoreland 2025..." enterkeyhint="search" />
        <button id="searchBtn">Search Usenet</button>
      </div>
      <div class="chips" id="filterChips">
        <span class="chip active" data-filter="all">All</span>
        <span class="chip" data-filter="1080p">1080p</span>
        <span class="chip" data-filter="2160p">4K UHD</span>
        <span class="chip" data-filter="movies">Movies (&gt;0.8 GB)</span>
        <span class="chip" data-filter="scenes">Scenes</span>
        <span class="chip" data-filter="cloud">In Cloud</span>
      </div>
      <div class="list" id="searchResults"></div>
    </div>

    <div class="card">
      <details>
        <summary>☁️ Ready in TorBox Cloud (Newest 15)</summary>
        <div class="list" id="cloudList"></div>
      </details>
    </div>

    <div class="card">
      <h2>❤️ My List (Protected from Pruning)</h2>
      <div class="list" id="myList"></div>
    </div>

    <div class="card">
      <h2>🕒 Recently Watched</h2>
      <div class="list" id="recentList"></div>
    </div>

    <div class="card">
      <h2>🎯 Wantlist (Auto-Hunted Every 15m)</h2>
      <div class="list" id="wantlist"></div>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const API = ${JSON.stringify(apiBase)};
    let lastResults = [];
    let activeFilter = 'all';
    let lastQuery = '';

    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 2800);
    }
    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    function renderSearchResults() {
      const box = document.getElementById('searchResults');
      const filtered = lastResults.filter((r) => {
        if (activeFilter === '1080p') return r.resolution === '1080p';
        if (activeFilter === '2160p') return r.resolution === '2160p';
        if (activeFilter === 'movies') return r.isMovie;
        if (activeFilter === 'scenes') return r.isScene;
        if (activeFilter === 'cloud') return r.inCloud;
        return true;
      });
      if (!filtered.length) {
        const wantBtn = lastQuery.length >= 3
          ? ' <button class="sec" onclick="addWantFromSearch()">+ Add "' + esc(lastQuery) + '" to Wantlist</button>'
          : '';
        box.innerHTML = '<div class="item-sub">No matching NZBs for this filter.' + wantBtn + '</div>';
        return;
      }
      box.innerHTML = filtered.map((r) => {
        const badges = [
          r.inCloud ? '<span class="badge cloud">☁️ In Cloud</span>' : '',
          '<span class="badge">' + esc(r.indexer) + '</span>',
          '<span class="badge res">' + esc(r.resolution) + '</span>',
          '<span class="badge">' + esc(r.sizeGb) + ' GB</span>',
          r.pubDate ? '<span class="badge">' + esc(r.pubDate) + '</span>' : '',
        ].filter(Boolean).join('');
        const actionBtn = r.inCloud
          ? '<button class="ok" disabled>✓ Ready</button>'
          : '<button onclick=\\'precache(' + JSON.stringify(JSON.stringify({protocol:r.protocol,url:r.downloadUrl,magnet:r.magnetUrl,title:r.title})) + ')\\'>⚡ Queue</button>';
        return '<div class="item"><div class="item-meta"><div class="item-title">' + esc(r.title) + '</div><div class="item-sub">' + badges + '</div></div><div class="item-actions">' + actionBtn + '</div></div>';
      }).join('');
    }

    async function doSearch() {
      const q = document.getElementById('nzbQuery').value.trim();
      if (q.length < 2) return;
      lastQuery = q;
      const box = document.getElementById('searchResults');
      box.innerHTML = '<div class="item-sub">Searching Usenet &amp; public torrents...</div>';
      const res = await fetch(API + '/api/search?q=' + encodeURIComponent(q));
      const d = await res.json();
      lastResults = d.results || [];
      if (d.indexerStatus) {
        const stText = Object.entries(d.indexerStatus).map(([k, v]) => k + ': ' + v).join(' · ');
        console.log('Indexer status:', stText);
      }
      renderSearchResults();
      if (d.indexerStatus) {
        const warn = Object.entries(d.indexerStatus)
          .filter(([, v]) => String(v).startsWith('http_') || String(v).startsWith('xml_err_'))
          .map(([k, v]) => k + ' (' + v + ')')
          .join(', ');
        if (warn) {
          box.insertAdjacentHTML('afterbegin', '<div class="item-sub" style="color:#f59e0b;margin-bottom:.35rem">Note: ' + esc(warn) + ' — showing available torrent/Usenet hits.</div>');
        }
      }
    }

    async function addWantFromSearch() {
      await fetch(API + '/api/wantlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'manual:' + lastQuery.toLowerCase().replace(/[^a-z0-9]+/g, '-'), kind: 'movie', title: lastQuery }),
      });
      toast('Added "' + lastQuery + '" to Wantlist');
      load();
    }

    document.getElementById('searchBtn').addEventListener('click', doSearch);
    document.getElementById('nzbQuery').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch();
    });
    document.querySelectorAll('#filterChips .chip').forEach((el) => {
      el.addEventListener('click', () => {
        document.querySelectorAll('#filterChips .chip').forEach((c) => c.classList.remove('active'));
        el.classList.add('active');
        activeFilter = el.dataset.filter;
        if (lastResults.length) renderSearchResults();
      });
    });

    async function load() {
      const res = await fetch(API + '/api/dashboard-data');
      const d = await res.json();
      if (!d.ok) return;
      const s = d.stats;
      const idxPills = (d.indexers || []).map((n) => '<span class="pill">' + esc(n) + '</span>').join('');
      document.getElementById('healthPills').innerHTML =
        '<span class="pill">Easynews ' + esc((d.easynewsFarm || 'lax').toUpperCase()) + '</span>' +
        idxPills +
        '<span class="pill muted">v' + esc(d.version) + '</span>';

      document.getElementById('statsGrid').innerHTML = [
        ['Verified Scenes', s.totalScenes],
        ['Full Movies', s.totalMovies],
        ['Ready in Cloud', s.torboxCloudReady],
        ['Indexed Fast-Play', s.indexedPlayable],
        ['My List', s.myListCount],
        ['Wantlist', s.wantlistCount],
      ].map(([l, v]) => '<div class="stat"><div class="val">' + esc(v) + '</div><div class="lbl">' + esc(l) + '</div></div>').join('');

      document.getElementById('cloudList').innerHTML = (d.cloudSample || []).length
        ? d.cloudSample.map((c) => '<div class="item"><div class="item-meta"><div class="item-title">' + esc(c.name) + '</div><div class="item-sub"><span class="badge">' + esc(c.protocol) + '</span><span class="badge">' + esc(c.sizeGb) + ' GB</span></div></div></div>').join('')
        : '<div class="item-sub">No completed TorBox Cloud items yet.</div>';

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
    async function precache(jsonStr) {
      const res = await fetch(API + '/api/precache', { method:'POST', headers:{'Content-Type':'application/json'}, body: jsonStr });
      const d = await res.json();
      toast(d.ok ? 'Queued on TorBox Pro (id ' + d.torboxId + ')' : ('Error: ' + (d.error || 'failed')));
      load();
    }

    document.getElementById('btnOpenConnect').addEventListener('click', async () => {
      toast('Running Open Connect pre-warmer...');
      const d = await fetch(API + '/admin/open-connect', { method: 'POST' }).then((r) => r.json());
      toast(d.upgraded > 0 ? 'Upgraded: ' + d.queuedTitle : (d.error ? 'Open Connect: ' + d.error : 'Checked ' + d.checked + ' items — nothing to upgrade'));
      load();
    });
    document.getElementById('btnRadar').addEventListener('click', async () => {
      toast('Running Reverse Usenet Radar...');
      const d = await fetch(API + '/admin/usenet-radar', { method: 'POST' }).then((r) => r.json());
      toast('Radar scanned ' + d.scanned + ' from ' + (d.indexerUsed || 'indexer') + ' (queued ' + d.queued + ')');
      load();
    });
    document.getElementById('btnRetention').addEventListener('click', async () => {
      toast('Running Cloud Retention Guard...');
      const d = await fetch(API + '/admin/cloud-retention', { method: 'POST' }).then((r) => r.json());
      toast('Kept ' + d.keptTotal + ' · Protected ' + d.protectedCount + ' · Removed ' + (d.deletedFailed + d.deletedStale));
      load();
    });
    document.getElementById('btnRefresh').addEventListener('click', () => {
      toast('Refreshing stats...');
      load();
    });

    load();
  </script>
</body>
</html>`;
}

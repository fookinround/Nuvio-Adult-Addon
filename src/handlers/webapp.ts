import type { ResolvedConfig } from '../types/config';

export const PWA_APP_NAME = 'Media Hub';

export function buildPwaManifest(configPrefix: string): Record<string, unknown> {
  const base = configPrefix ? `/${configPrefix}/app` : '/app';
  return {
    name: PWA_APP_NAME,
    short_name: PWA_APP_NAME,
    description: 'Private personal media streaming hub',
    start_url: base,
    scope: base,
    display: 'standalone',
    orientation: 'any',
    background_color: '#0a0c10',
    theme_color: '#0a0c10',
    icons: [
      {
        src: `${base}/icon.svg`,
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any maskable',
      },
    ],
  };
}

/**
 * Discreet minimalist dark app icon for iPad Home Screen.
 */
export function renderAppIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#171c28"/>
      <stop offset="100%" stop-color="#0b0d13"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#3b82f6"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <rect x="88" y="108" width="336" height="296" rx="44" fill="none" stroke="url(#accent)" stroke-width="24" opacity="0.9"/>
  <path d="M220 192 L326 256 L220 320 Z" fill="#f8fafc"/>
</svg>`;
}

export function renderWebAppHtml(
  config: ResolvedConfig,
  origin: string,
  configPrefix: string
): string {
  const apiBase = configPrefix ? `${origin}/${configPrefix}` : origin;
  const appBase = `${apiBase}/app`;

  const bootConfig = JSON.stringify({
    apiBase,
    appBase,
    appName: PWA_APP_NAME,
    hasEasynews: Boolean(config.easynewsUsername && config.easynewsPassword),
    hasTorBox: Boolean(config.torboxApiKey),
    hasRealDebrid: Boolean(config.realDebridApiKey),
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="${PWA_APP_NAME}" />
  <meta name="theme-color" content="#0a0c10" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${PWA_APP_NAME}</title>
  <link rel="manifest" href="${appBase}/manifest.webmanifest" />
  <link rel="icon" type="image/svg+xml" href="${appBase}/icon.svg" />
  <link id="apple-touch-icon" rel="apple-touch-icon" href="${appBase}/icon.svg" />
  <style>
    :root {
      --bg: #0a0c10;
      --bg-elev: #121620;
      --bg-card: #161b26;
      --bg-hover: #1e2536;
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f3f6fc;
      --text-muted: #9aa4b8;
      --text-dim: #6e788e;
      --accent: #f43f5e;
      --accent-soft: rgba(244, 63, 94, 0.16);
      --accent-2: #6366f1;
      --green: #22c55e;
      --amber: #f59e0b;
      --radius: 14px;
      --radius-sm: 10px;
      --safe-top: env(safe-area-inset-top, 0px);
      --safe-bottom: env(safe-area-inset-bottom, 0px);
    }

    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      min-height: 100dvh;
      overflow-x: hidden;
    }

    /* Sticky Top Header */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      background: rgba(10, 12, 16, 0.88);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border-bottom: 1px solid var(--border);
      padding: calc(10px + var(--safe-top)) 18px 10px;
    }
    .topbar-inner {
      max-width: 1440px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 17px;
      letter-spacing: -0.02em;
      cursor: pointer;
      user-select: none;
      flex-shrink: 0;
    }
    .brand-icon {
      width: 32px;
      height: 32px;
      border-radius: 9px;
      background: linear-gradient(135deg, #6366f1, #3b82f6);
      display: grid;
      place-items: center;
      color: #fff;
      font-size: 14px;
    }
    .back-btn {
      display: none;
      align-items: center;
      gap: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border-strong);
      color: var(--text);
      padding: 8px 14px;
      border-radius: 999px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .back-btn.visible { display: inline-flex; }
    .back-btn:active { transform: scale(0.97); }

    .search-wrap {
      flex: 1;
      min-width: 180px;
      max-width: 520px;
      position: relative;
      display: flex;
      align-items: center;
    }
    .search-input {
      width: 100%;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 999px;
      padding: 10px 38px 10px 16px;
      font-size: 15px;
      outline: none;
      transition: border-color 0.15s, background 0.15s;
    }
    .search-input:focus {
      border-color: var(--accent);
      background: var(--bg-card);
    }
    .search-clear {
      position: absolute;
      right: 10px;
      background: none;
      border: none;
      color: var(--text-muted);
      font-size: 18px;
      cursor: pointer;
      display: none;
      padding: 4px 6px;
    }
    .search-clear.visible { display: block; }

    /* Primary Nav Tabs */
    .nav-bar {
      max-width: 1440px;
      margin: 10px auto 0;
      display: flex;
      gap: 8px;
      overflow-x: auto;
      scrollbar-width: none;
      padding-bottom: 2px;
    }
    .nav-bar::-webkit-scrollbar { display: none; }
    .nav-tab {
      flex-shrink: 0;
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-muted);
      padding: 8px 15px;
      border-radius: 999px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .nav-tab:hover { color: var(--text); background: var(--bg-elev); }
    .nav-tab.active {
      background: var(--text);
      color: #0a0c10;
    }
    .nav-badge {
      background: var(--accent);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
    }

    /* Quick-Jump Filter Pills */
    .pills-bar {
      max-width: 1440px;
      margin: 12px auto 0;
      padding: 0 18px;
      display: flex;
      gap: 8px;
      overflow-x: auto;
      scrollbar-width: none;
      align-items: center;
    }
    .pills-bar::-webkit-scrollbar { display: none; }
    .pills-bar.hidden { display: none; }
    .pill-divider {
      width: 1px;
      height: 20px;
      background: var(--border-strong);
      flex-shrink: 0;
      margin: 0 2px;
    }
    .pill {
      flex-shrink: 0;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      color: var(--text-muted);
      padding: 7px 14px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
      white-space: nowrap;
    }
    .pill:hover { border-color: var(--border-strong); color: var(--text); }
    .pill.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: #fff;
    }
    .pill.studio-pill {
      border-color: rgba(99, 102, 241, 0.35);
      color: #c7d2fe;
    }
    .pill.studio-pill:hover {
      background: rgba(99, 102, 241, 0.2);
      color: #fff;
    }

    /* Main Container */
    .main {
      max-width: 1440px;
      margin: 0 auto;
      padding: 16px 18px calc(36px + var(--safe-bottom));
    }

    .section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin: 4px 0 14px;
      flex-wrap: wrap;
    }
    .section-title {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .section-sub {
      color: var(--text-muted);
      font-size: 13px;
    }
    .btn-subtle {
      background: var(--bg-card);
      border: 1px solid var(--border);
      color: var(--text-muted);
      padding: 7px 13px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-subtle:hover { color: var(--text); border-color: var(--border-strong); }

    /* Grids */
    .grid-scenes {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 18px;
    }
    .grid-studios {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 16px;
    }
    .grid-performers {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 16px;
    }
    @media (min-width: 1320px) {
      .grid-scenes { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      .grid-performers { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    }
    @media (max-width: 960px) {
      .grid-scenes { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
      .grid-studios { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .grid-performers { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    }
    @media (max-width: 600px) {
      .grid-scenes { grid-template-columns: 1fr; gap: 16px; }
      .grid-studios { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-performers { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    /* Scene Card (16:9 Widescreen) */
    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      cursor: pointer;
      transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
      display: flex;
      flex-direction: column;
    }
    .card:hover {
      transform: translateY(-2px);
      border-color: var(--border-strong);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
    }
    .card:active { transform: scale(0.985); }

    .thumb-wrap {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      background: #0e1118;
      overflow: hidden;
    }
    .thumb-wrap.portrait {
      aspect-ratio: 2 / 3;
    }
    .thumb-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      transition: transform 0.25s ease;
    }
    .thumb-wrap.portrait img {
      object-position: top center;
    }
    .thumb-wrap.studio-logo {
      background: radial-gradient(circle at center, #1b2232 0%, #0e1118 100%);
      padding: 18px;
    }
    .thumb-wrap.studio-logo img {
      object-fit: contain;
    }
    .card:hover .thumb-wrap img { transform: scale(1.03); }

    .thumb-badge {
      position: absolute;
      bottom: 8px;
      right: 8px;
      background: rgba(10, 12, 16, 0.82);
      backdrop-filter: blur(6px);
      color: #e2e8f0;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 6px;
    }
    .thumb-studio {
      position: absolute;
      top: 8px;
      left: 8px;
      background: rgba(10, 12, 16, 0.78);
      backdrop-filter: blur(6px);
      color: #f8fafc;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 6px;
      max-width: 75%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .play-overlay {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      background: rgba(0, 0, 0, 0.2);
      opacity: 0;
      transition: opacity 0.16s;
    }
    .card:hover .play-overlay { opacity: 1; }
    .play-circle {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      background: rgba(244, 63, 94, 0.92);
      display: grid;
      place-items: center;
      color: #fff;
      font-size: 18px;
      box-shadow: 0 6px 18px rgba(244, 63, 94, 0.45);
    }

    .card-body {
      padding: 11px 13px 13px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
    }
    .card-title {
      font-size: 14px;
      font-weight: 600;
      line-height: 1.35;
      color: var(--text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .card-meta {
      font-size: 12px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Load More */
    .load-more-wrap {
      display: flex;
      justify-content: center;
      margin-top: 26px;
    }
    .btn-primary {
      background: var(--accent);
      color: #fff;
      border: none;
      padding: 11px 24px;
      border-radius: 999px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: opacity 0.15s, transform 0.1s;
    }
    .btn-primary:hover { opacity: 0.92; }
    .btn-primary:active { transform: scale(0.97); }
    .btn-primary:disabled { opacity: 0.45; cursor: default; }

    /* Player View */
    .player-view {
      max-width: 1180px;
      margin: 0 auto;
    }
    .video-stage {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      background: #000;
      border-radius: var(--radius);
      overflow: hidden;
      border: 1px solid var(--border);
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.6);
    }
    .video-stage video {
      width: 100%;
      height: 100%;
      display: block;
      background: #000;
    }
    .player-overlay {
      position: absolute;
      inset: 0;
      background: rgba(10, 12, 16, 0.78);
      backdrop-filter: blur(8px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 20px;
      text-align: center;
    }
    .player-overlay.hidden { display: none; }
    .spinner {
      width: 38px;
      height: 38px;
      border: 3px solid rgba(255, 255, 255, 0.16);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    .player-bar {
      margin-top: 14px;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .player-bar-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .active-source-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: #e2e8f0;
    }
    .dot-live {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--green);
    }
    .ext-players {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ext-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border-strong);
      color: var(--text);
      text-decoration: none;
      padding: 8px 13px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .ext-btn:hover { background: var(--bg-hover); }
    .ext-btn.disabled { opacity: 0.4; pointer-events: none; }

    .scene-details {
      margin-top: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .scene-title {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      line-height: 1.25;
    }
    .chips-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .chip {
      background: var(--bg-card);
      border: 1px solid var(--border);
      color: var(--text);
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .chip:hover { border-color: var(--accent); }
    .chip.studio { background: rgba(99, 102, 241, 0.16); border-color: rgba(99, 102, 241, 0.45); color: #c7d2fe; }
    .chip.performer { background: var(--accent-soft); border-color: rgba(244, 63, 94, 0.45); color: #fecdd3; }
    .chip.tag { color: var(--text-muted); }

    .scene-desc {
      margin: 0;
      color: var(--text-muted);
      font-size: 14px;
      line-height: 1.55;
      white-space: pre-line;
    }

    /* Stream Switcher List */
    .sources-section {
      margin-top: 18px;
    }
    .sources-title {
      font-size: 15px;
      font-weight: 700;
      margin: 0 0 10px;
      color: var(--text-muted);
    }
    .sources-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 720px) {
      .sources-grid { grid-template-columns: 1fr; }
    }
    .source-item {
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 11px 14px;
      cursor: pointer;
      text-align: left;
      color: var(--text);
      display: flex;
      flex-direction: column;
      gap: 4px;
      transition: border-color 0.15s, background 0.15s;
    }
    .source-item:hover { border-color: var(--border-strong); background: var(--bg-card); }
    .source-item.active {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .source-name {
      font-size: 13px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .source-desc {
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.4;
      word-break: break-word;
    }

    /* Entity (Studio / Performer) Hero */
    .entity-hero {
      display: flex;
      gap: 20px;
      align-items: center;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px;
      margin-bottom: 20px;
      flex-wrap: wrap;
    }
    .entity-avatar {
      width: 110px;
      height: 150px;
      border-radius: 12px;
      object-fit: cover;
      object-position: top center;
      background: #0e1118;
      flex-shrink: 0;
    }
    .entity-avatar.studio {
      width: 190px;
      height: 108px;
      object-fit: contain;
      padding: 12px;
      background: radial-gradient(circle at center, #1b2232 0%, #0e1118 100%);
    }
    .entity-info { flex: 1; min-width: 220px; }
    .entity-info h2 { margin: 0 0 6px; font-size: 24px; }
    .entity-info p { margin: 0; color: var(--text-muted); font-size: 14px; line-height: 1.5; }

    /* Skeleton & Empty States */
    .skeleton {
      background: linear-gradient(90deg, #141923 25%, #1d2433 50%, #141923 75%);
      background-size: 200% 100%;
      animation: shimmer 1.2s infinite;
    }
    @keyframes shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    .empty-state {
      text-align: center;
      padding: 56px 20px;
      color: var(--text-muted);
    }
    .empty-state h3 { margin: 0 0 8px; color: var(--text); }
    .toast {
      position: fixed;
      bottom: calc(20px + var(--safe-bottom));
      left: 50%;
      transform: translateX(-50%);
      background: #1e293b;
      color: #fff;
      border: 1px solid var(--border-strong);
      padding: 10px 18px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      z-index: 100;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <button id="backBtn" class="back-btn" type="button">← Back</button>
      <div id="brandBtn" class="brand" role="button" tabindex="0">
        <div class="brand-icon">▶</div>
        <span>${PWA_APP_NAME}</span>
      </div>
      <form id="searchForm" class="search-wrap" role="search">
        <input id="searchInput" class="search-input" type="search" placeholder="Search scenes, performers, studios..." autocomplete="off" />
        <button id="searchClear" class="search-clear" type="button" aria-label="Clear search">×</button>
      </form>
    </div>
    <nav id="navBar" class="nav-bar" aria-label="Primary navigation">
      <button class="nav-tab active" data-tab="favorites" type="button">Favorites</button>
      <button class="nav-tab" data-tab="trending" type="button">Trending</button>
      <button class="nav-tab" data-tab="studios" type="button">Studios</button>
      <button class="nav-tab" data-tab="performers" type="button">Performers</button>
      <button class="nav-tab" data-tab="tags" type="button">Tags</button>
      <button class="nav-tab" data-tab="history" type="button">History <span id="historyBadge" class="nav-badge" style="display:none">0</span></button>
    </nav>
  </header>

  <div id="pillsBar" class="pills-bar"></div>
  <main id="main" class="main"></main>
  <div id="toast" class="toast"></div>

  <script>
    const BOOT = ${bootConfig};
    const HISTORY_KEY = 'mediahub_history_v1';

    const POPULAR_TAGS = [
      'MILF', 'Mature', 'Cougar', 'Stepmom', 'Big Tits', 'Natural Tits', 'Busty',
      'Brunette', 'Blonde', 'Redhead', 'Petite', 'Curvy', 'Latina', 'Asian', 'Ebony',
      'POV', 'Amateur', 'Homemade', 'Anal', 'Creampie', 'Threesome', 'Lesbian',
      'Interracial', 'Massage', 'Office', 'Lingerie', 'Stockings', 'Public', 'Casting'
    ];

    const FAVORITE_FILTERS = [
      'All Favorites', 'Favorite Performers', 'Favorite Studios', 'Trending',
      'MILF', 'Mature', 'Cougar', 'Stepmom', 'Big Tits', 'POV', 'Anal', 'Creampie', 'Threesome', 'Amateur'
    ];

    const TRENDING_FILTERS = ['Trending', 'Popular', 'Latest'];

    const state = {
      tab: 'favorites',
      filter: 'All Favorites',
      searchQuery: '',
      skip: 0,
      items: [],
      loading: false,
      hasMore: true,
      favStudios: [],
      viewStack: [], // { view: 'grid' | 'entity' | 'player', ... }
      currentView: 'grid',
      currentEntity: null,
      currentScene: null,
      currentStreams: [],
      activeStreamIndex: -1,
      resolvedUrl: '',
      resolveAbort: null,
    };

    const $ = (id) => document.getElementById(id);

    // Generate crisp PNG apple-touch-icon for iPadOS Home Screen
    (function setupAppleTouchIcon() {
      try {
        const c = document.createElement('canvas');
        c.width = 180; c.height = 180;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        const g = ctx.createLinearGradient(0, 0, 180, 180);
        g.addColorStop(0, '#171c28');
        g.addColorStop(1, '#0b0d13');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 180, 180);
        const ag = ctx.createLinearGradient(30, 38, 150, 142);
        ag.addColorStop(0, '#6366f1');
        ag.addColorStop(1, '#3b82f6');
        ctx.strokeStyle = ag;
        ctx.lineWidth = 9;
        ctx.beginPath();
        ctx.roundRect(32, 40, 116, 100, 16);
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.moveTo(76, 67);
        ctx.lineTo(116, 90);
        ctx.lineTo(76, 113);
        ctx.closePath();
        ctx.fill();
        $('apple-touch-icon').href = c.toDataURL('image/png');
      } catch {}
    })();

    function esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function showToast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(showToast._t);
      showToast._t = setTimeout(() => t.classList.remove('show'), 2600);
    }

    function getHistory() {
      try {
        const raw = localStorage.getItem(HISTORY_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    }

    function saveToHistory(scene) {
      if (!scene || !scene.id) return;
      const list = getHistory().filter((x) => x.id !== scene.id);
      list.unshift({
        id: scene.id,
        name: scene.name || scene.title || 'Untitled',
        poster: scene.poster || scene.thumbnail || scene.background || '',
        releaseInfo: scene.releaseInfo || (scene.released ? String(scene.released).slice(0, 10) : ''),
        description: scene.description || '',
        genres: scene.genres || [],
        watchedAt: Date.now(),
      });
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 60)));
      } catch {}
      updateHistoryBadge();
    }

    function clearHistory() {
      try { localStorage.removeItem(HISTORY_KEY); } catch {}
      updateHistoryBadge();
      if (state.tab === 'history') renderHistoryView();
      showToast('Watch history cleared');
    }

    function updateHistoryBadge() {
      const count = getHistory().length;
      const b = $('historyBadge');
      b.textContent = String(count);
      b.style.display = count > 0 ? 'inline-block' : 'none';
    }

    async function apiGet(path) {
      const res = await fetch(BOOT.apiBase + path);
      if (!res.ok) throw new Error('Request failed (' + res.status + ')');
      return res.json();
    }

    function buildCatalogPath(type, id, params) {
      const parts = [];
      for (const [k, v] of Object.entries(params || {})) {
        if (v !== undefined && v !== null && v !== '') {
          parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
        }
      }
      if (parts.length === 0) return '/catalog/' + type + '/' + id + '.json';
      return '/catalog/' + type + '/' + id + '/' + parts.join('&') + '.json';
    }

    function updateChrome() {
      const inSubView = state.currentView !== 'grid';
      $('backBtn').classList.toggle('visible', inSubView);
      $('pillsBar').classList.toggle('hidden', inSubView || state.tab === 'studios' || state.tab === 'performers' || state.tab === 'history' || Boolean(state.searchQuery));

      document.querySelectorAll('.nav-tab').forEach((btn) => {
        btn.classList.toggle('active', !inSubView && !state.searchQuery && btn.dataset.tab === state.tab);
      });
    }

    function renderPills() {
      const bar = $('pillsBar');
      if (state.currentView !== 'grid' || state.searchQuery) {
        bar.classList.add('hidden');
        return;
      }

      if (state.tab === 'favorites') {
        const favStudioButtons = state.favStudios.slice(0, 10).map((s) =>
          '<button class="pill studio-pill" data-studio-id="' + esc(s.id) + '" type="button">★ ' + esc(s.name) + '</button>'
        ).join('');
        const filterButtons = FAVORITE_FILTERS.map((f) =>
          '<button class="pill' + (state.filter === f ? ' active' : '') + '" data-filter="' + esc(f) + '" type="button">' + esc(f) + '</button>'
        ).join('');
        bar.innerHTML = filterButtons + (favStudioButtons ? '<div class="pill-divider"></div>' + favStudioButtons : '');
        bar.classList.remove('hidden');
      } else if (state.tab === 'trending') {
        const sortBtns = TRENDING_FILTERS.map((f) =>
          '<button class="pill' + (state.filter === f ? ' active' : '') + '" data-filter="' + esc(f) + '" type="button">' + esc(f) + '</button>'
        ).join('');
        const studioBtns = state.favStudios.slice(0, 10).map((s) =>
          '<button class="pill studio-pill" data-studio-id="' + esc(s.id) + '" type="button">★ ' + esc(s.name) + '</button>'
        ).join('');
        bar.innerHTML = sortBtns + (studioBtns ? '<div class="pill-divider"></div>' + studioBtns : '');
        bar.classList.remove('hidden');
      } else if (state.tab === 'tags') {
        bar.innerHTML = POPULAR_TAGS.map((t) =>
          '<button class="pill' + (state.filter === t ? ' active' : '') + '" data-filter="' + esc(t) + '" type="button">' + esc(t) + '</button>'
        ).join('');
        bar.classList.remove('hidden');
      } else {
        bar.classList.add('hidden');
      }
    }

    function renderSkeletonGrid(kind = 'scenes', count = 8) {
      const cls = kind === 'performers' ? 'grid-performers' : kind === 'studios' ? 'grid-studios' : 'grid-scenes';
      const thumbCls = kind === 'performers' ? 'thumb-wrap portrait skeleton' : 'thumb-wrap skeleton';
      let html = '<div class="' + cls + '">';
      for (let i = 0; i < count; i++) {
        html += '<div class="card"><div class="' + thumbCls + '"></div><div class="card-body"><div class="skeleton" style="height:14px;width:82%;border-radius:4px"></div><div class="skeleton" style="height:11px;width:50%;border-radius:4px;margin-top:6px"></div></div></div>';
      }
      html += '</div>';
      return html;
    }

    function sceneCardHtml(item) {
      const studio = Array.isArray(item.genres) && item.genres.length > 0 ? item.genres[0] : '';
      const date = item.releaseInfo || (item.released ? String(item.released).slice(0, 10) : '');
      const img = item.poster || item.thumbnail || item.background || '';
      const subtitle = item.description || '';
      return '<article class="card" data-scene-id="' + esc(item.id) + '">' +
        '<div class="thumb-wrap">' +
          (img ? '<img src="' + esc(img) + '" alt="' + esc(item.name || item.title) + '" loading="lazy" />' : '') +
          (studio ? '<span class="thumb-studio">' + esc(studio) + '</span>' : '') +
          (date ? '<span class="thumb-badge">' + esc(date) + '</span>' : '') +
          '<div class="play-overlay"><div class="play-circle">▶</div></div>' +
        '</div>' +
        '<div class="card-body">' +
          '<div class="card-title">' + esc(item.name || item.title || 'Untitled') + '</div>' +
          (subtitle ? '<div class="card-meta">' + esc(subtitle) + '</div>' : '') +
        '</div>' +
      '</article>';
    }

    function studioCardHtml(item) {
      const img = item.poster || item.background || '';
      return '<article class="card" data-entity-id="' + esc(item.id) + '" data-entity-kind="studio">' +
        '<div class="thumb-wrap studio-logo">' +
          (img ? '<img src="' + esc(img) + '" alt="' + esc(item.name) + '" loading="lazy" />' : '<div style="display:grid;place-items:center;height:100%;font-weight:700;color:var(--text-muted)">' + esc(item.name) + '</div>') +
        '</div>' +
        '<div class="card-body">' +
          '<div class="card-title">' + esc(item.name) + '</div>' +
        '</div>' +
      '</article>';
    }

    function performerCardHtml(item) {
      const img = item.poster || item.background || '';
      return '<article class="card" data-entity-id="' + esc(item.id) + '" data-entity-kind="performer">' +
        '<div class="thumb-wrap portrait">' +
          (img ? '<img src="' + esc(img) + '" alt="' + esc(item.name) + '" loading="lazy" />' : '') +
        '</div>' +
        '<div class="card-body">' +
          '<div class="card-title">' + esc(item.name) + '</div>' +
        '</div>' +
      '</article>';
    }

    async function loadFavoriteStudiosCache() {
      try {
        const res = await apiGet(buildCatalogPath('series', 'stash-fav-studios'));
        state.favStudios = Array.isArray(res.metas) ? res.metas : [];
        renderPills();
      } catch {}
    }

    async function loadGrid(reset = true) {
      if (state.loading) return;
      state.loading = true;
      state.currentView = 'grid';
      updateChrome();
      renderPills();

      if (reset) {
        state.skip = 0;
        state.items = [];
        state.hasMore = true;
      }

      const main = $('main');
      if (state.tab === 'history' && !state.searchQuery) {
        state.loading = false;
        renderHistoryView();
        return;
      }

      if (reset) {
        const skKind = state.tab === 'performers' ? 'performers' : state.tab === 'studios' ? 'studios' : 'scenes';
        main.innerHTML = renderSkeletonGrid(skKind, 8);
      }

      try {
        if (state.searchQuery) {
          await loadSearchResults(state.searchQuery);
          return;
        }

        if (state.tab === 'studios') {
          const [favRes, allRes] = await Promise.all([
            apiGet(buildCatalogPath('series', 'stash-fav-studios')),
            apiGet(buildCatalogPath('series', 'tpdb-studios', { skip: state.skip })),
          ]);
          const favs = Array.isArray(favRes.metas) ? favRes.metas : [];
          state.favStudios = favs;
          const favIds = new Set(favs.map((s) => s.id));
          const others = (Array.isArray(allRes.metas) ? allRes.metas : []).filter((s) => !favIds.has(s.id));

          let html = '';
          if (favs.length > 0) {
            html += '<div class="section-header"><h2 class="section-title">★ My Favorite Studios</h2><span class="section-sub">' + favs.length + ' synced from StashDB</span></div>';
            html += '<div class="grid-studios">' + favs.map(studioCardHtml).join('') + '</div>';
          }
          html += '<div class="section-header" style="margin-top:26px"><h2 class="section-title">Top Studios</h2></div>';
          html += '<div class="grid-studios">' + others.map(studioCardHtml).join('') + '</div>';
          main.innerHTML = html;
          state.hasMore = false;
          return;
        }

        if (state.tab === 'performers') {
          const [favRes, allRes] = await Promise.all([
            reset ? apiGet(buildCatalogPath('series', 'stash-fav-performers')) : Promise.resolve({ metas: [] }),
            apiGet(buildCatalogPath('series', 'tpdb-performers', { skip: state.skip })),
          ]);
          const favs = Array.isArray(favRes.metas) ? favRes.metas : [];
          const more = Array.isArray(allRes.metas) ? allRes.metas : [];
          if (reset) state.items = more;
          else state.items = state.items.concat(more);
          state.hasMore = more.length >= 20;

          let html = '';
          if (favs.length > 0) {
            state.favPerformers = favs;
          }
          const savedFavs = state.favPerformers || [];
          if (savedFavs.length > 0) {
            html += '<div class="section-header"><h2 class="section-title">★ My Favorite Performers</h2><span class="section-sub">' + savedFavs.length + ' synced from StashDB</span></div>';
            html += '<div class="grid-performers">' + savedFavs.map(performerCardHtml).join('') + '</div>';
          }
          html += '<div class="section-header" style="margin-top:26px"><h2 class="section-title">Top Performers</h2></div>';
          html += '<div class="grid-performers">' + state.items.map(performerCardHtml).join('') + '</div>';
          if (state.hasMore) {
            html += '<div class="load-more-wrap"><button id="loadMoreBtn" class="btn-primary" type="button">Load More</button></div>';
          }
          main.innerHTML = html;
          return;
        }

        // Scene catalogs: favorites, trending, tags
        let catalogId = 'stash-fav-scenes';
        let genre = state.filter;
        let heading = 'Latest from My Favorites';

        if (state.tab === 'favorites') {
          catalogId = 'stash-fav-scenes';
          genre = state.filter === 'All Favorites' ? '' : state.filter;
          heading = state.filter === 'All Favorites' ? 'Latest from My Favorites' : 'Favorites · ' + state.filter;
        } else if (state.tab === 'trending') {
          catalogId = 'tpdb-scenes';
          genre = state.filter || 'Trending';
          heading = genre + ' Scenes';
        } else if (state.tab === 'tags') {
          catalogId = 'stash-tags';
          genre = state.filter || 'MILF';
          heading = 'Tag · ' + genre;
        }

        const res = await apiGet(buildCatalogPath('movie', catalogId, { genre, skip: state.skip }));
        const metas = Array.isArray(res.metas) ? res.metas : [];
        state.items = reset ? metas : state.items.concat(metas);
        state.hasMore = metas.length >= 20;

        if (state.items.length === 0) {
          main.innerHTML = '<div class="empty-state"><h3>No scenes found</h3><p>Try another filter or search term.</p></div>';
          return;
        }

        let html = '<div class="section-header"><h2 class="section-title">' + esc(heading) + '</h2><span class="section-sub">' + state.items.length + ' scenes</span></div>';
        html += '<div class="grid-scenes">' + state.items.map(sceneCardHtml).join('') + '</div>';
        if (state.hasMore) {
          html += '<div class="load-more-wrap"><button id="loadMoreBtn" class="btn-primary" type="button">Load More</button></div>';
        }
        main.innerHTML = html;
      } catch (err) {
        main.innerHTML = '<div class="empty-state"><h3>Could not load catalog</h3><p>' + esc(err.message || err) + '</p></div>';
      } finally {
        state.loading = false;
      }
    }

    async function loadSearchResults(query) {
      const main = $('main');
      const [scenesRes, perfRes, studioRes] = await Promise.all([
        apiGet(buildCatalogPath('movie', 'tpdb-scenes', { search: query })).catch(() => ({ metas: [] })),
        apiGet(buildCatalogPath('series', 'tpdb-performers', { search: query })).catch(() => ({ metas: [] })),
        apiGet(buildCatalogPath('series', 'tpdb-studios', { search: query })).catch(() => ({ metas: [] })),
      ]);

      const scenes = scenesRes.metas || [];
      const performers = perfRes.metas || [];
      const studios = studioRes.metas || [];

      if (!scenes.length && !performers.length && !studios.length) {
        main.innerHTML = '<div class="empty-state"><h3>No results for "' + esc(query) + '"</h3><p>Try a performer name, studio, or shorter keyword.</p></div>';
        return;
      }

      let html = '<div class="section-header"><h2 class="section-title">Results for "' + esc(query) + '"</h2></div>';
      if (performers.length) {
        html += '<div class="section-header"><h3 class="section-title" style="font-size:17px">Performers</h3></div>';
        html += '<div class="grid-performers">' + performers.slice(0, 10).map(performerCardHtml).join('') + '</div>';
      }
      if (studios.length) {
        html += '<div class="section-header" style="margin-top:22px"><h3 class="section-title" style="font-size:17px">Studios</h3></div>';
        html += '<div class="grid-studios">' + studios.slice(0, 8).map(studioCardHtml).join('') + '</div>';
      }
      if (scenes.length) {
        html += '<div class="section-header" style="margin-top:22px"><h3 class="section-title" style="font-size:17px">Scenes</h3></div>';
        html += '<div class="grid-scenes">' + scenes.map(sceneCardHtml).join('') + '</div>';
      }
      main.innerHTML = html;
    }

    function renderHistoryView() {
      const list = getHistory();
      const main = $('main');
      if (list.length === 0) {
        main.innerHTML = '<div class="empty-state"><h3>No watch history yet</h3><p>Videos you watch on this device will appear here privately.</p></div>';
        return;
      }
      let html = '<div class="section-header"><h2 class="section-title">Recently Watched</h2><button id="clearHistBtn" class="btn-subtle" type="button">Clear History</button></div>';
      html += '<div class="grid-scenes">' + list.map(sceneCardHtml).join('') + '</div>';
      main.innerHTML = html;
      const btn = $('clearHistBtn');
      if (btn) btn.addEventListener('click', clearHistory);
    }

    async function openEntity(entityId, entityKind = 'studio', pushStack = true) {
      if (pushStack) {
        state.viewStack.push({
          view: state.currentView,
          entity: state.currentEntity,
          scene: state.currentScene,
        });
      }
      state.currentView = 'entity';
      state.currentEntity = { id: entityId, kind: entityKind };
      updateChrome();
      window.scrollTo({ top: 0, behavior: 'instant' });

      const main = $('main');
      main.innerHTML = renderSkeletonGrid('scenes', 6);

      try {
        const res = await apiGet('/meta/series/' + encodeURIComponent(entityId) + '.json');
        const meta = res.meta;
        if (!meta) throw new Error('Details not found');

        const isStudio = entityKind === 'studio' || entityId.includes(':site:');
        const videos = Array.isArray(meta.videos) ? meta.videos : [];
        const years = [...new Set(videos.map((v) => v.season).filter(Boolean))].sort((a, b) => b - a);

        const renderVideos = (yearFilter) => {
          const filtered = yearFilter ? videos.filter((v) => v.season === yearFilter) : videos;
          const mapped = filtered.map((v) => ({
            id: v.id,
            name: v.title,
            poster: v.thumbnail,
            releaseInfo: v.released ? String(v.released).slice(0, 10) : '',
            description: v.overview || '',
            genres: isStudio ? [meta.name] : [],
          }));
          $('entityScenesGrid').innerHTML = mapped.length
            ? mapped.map(sceneCardHtml).join('')
            : '<div class="empty-state"><h3>No scenes found</h3></div>';
        };

        let html = '<div class="entity-hero">' +
          (meta.poster ? '<img class="entity-avatar' + (isStudio ? ' studio' : '') + '" src="' + esc(meta.poster) + '" alt="' + esc(meta.name) + '" />' : '') +
          '<div class="entity-info"><h2>' + esc(meta.name) + '</h2>' +
          (meta.description ? '<p>' + esc(meta.description) + '</p>' : '') +
          '<p style="margin-top:8px;color:var(--text-dim)">' + videos.length + ' scenes available</p></div></div>';

        if (years.length > 1) {
          html += '<div id="yearPills" class="chips-row" style="margin-bottom:16px">' +
            '<button class="pill active" data-year="" type="button">All Years</button>' +
            years.map((y) => '<button class="pill" data-year="' + y + '" type="button">' + y + '</button>').join('') +
          '</div>';
        }
        html += '<div id="entityScenesGrid" class="grid-scenes"></div>';
        main.innerHTML = html;

        renderVideos(null);
        const yp = $('yearPills');
        if (yp) {
          yp.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-year]');
            if (!btn) return;
            yp.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
            btn.classList.add('active');
            const y = btn.dataset.year ? Number(btn.dataset.year) : null;
            renderVideos(y);
          });
        }
      } catch (err) {
        main.innerHTML = '<div class="empty-state"><h3>Could not load details</h3><p>' + esc(err.message || err) + '</p></div>';
      }
    }

    function isLikelyMkv(stream) {
      const txt = ((stream.name || '') + ' ' + (stream.description || '') + ' ' + (stream.title || '')).toLowerCase();
      return txt.includes('.mkv') || txt.includes('mkv');
    }

    function pickBestStreamIndex(streams) {
      if (!streams.length) return -1;
      // Prefer Easynews MP4 first (instant + native iPad Safari playback), then cached MP4, then first stream
      const easyMp4 = streams.findIndex((s) => (s.name || '').includes('Easynews') && !isLikelyMkv(s));
      if (easyMp4 >= 0) return easyMp4;
      const anyCachedMp4 = streams.findIndex((s) => (s.name || '').includes('⚡') && !isLikelyMkv(s));
      if (anyCachedMp4 >= 0) return anyCachedMp4;
      const anyMp4 = streams.findIndex((s) => !isLikelyMkv(s));
      if (anyMp4 >= 0) return anyMp4;
      return 0;
    }

    async function resolveDirectStreamUrl(resolveUrl, statusCb, signal) {
      let currentUrl = resolveUrl;
      for (let hop = 0; hop < 7; hop++) {
        const u = new URL(currentUrl);
        u.searchParams.set('format', 'json');
        const res = await fetch(u.toString(), { signal });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.url) {
          // If the redirect points back to our own /resolve endpoint (polling hop), follow it
          if (data.url.includes('/resolve/') && data.url.includes('hop=')) {
            currentUrl = data.url;
            statusCb('Preparing stream on debrid server (step ' + (hop + 2) + ')...');
            continue;
          }
          return data.url;
        }
        throw new Error(data.error || 'Could not resolve stream (' + res.status + ')');
      }
      throw new Error('Stream took too long to prepare — try another source below.');
    }

    function updateExternalPlayerLinks(url) {
      const encoded = encodeURIComponent(url);
      const out = $('extOutplayer');
      const vlc = $('extVlc');
      const inf = $('extInfuse');
      const raw = $('extDirect');
      if (!out) return;

      if (!url) {
        [out, vlc, inf, raw].forEach((el) => el.classList.add('disabled'));
        return;
      }
      out.href = 'outplayer://' + url;
      vlc.href = 'vlc-x-callback://x-callback-url/stream?url=' + encoded;
      inf.href = 'infuse://x-callback-url/play?url=' + encoded;
      raw.href = url;
      [out, vlc, inf, raw].forEach((el) => el.classList.remove('disabled'));
    }

    async function playStreamAtIndex(idx, autoFallback = false) {
      const streams = state.currentStreams;
      if (idx < 0 || idx >= streams.length) return;
      if (state.resolveAbort) state.resolveAbort.abort();
      state.resolveAbort = new AbortController();

      state.activeStreamIndex = idx;
      state.resolvedUrl = '';
      const stream = streams[idx];

      document.querySelectorAll('.source-item').forEach((el, i) => {
        el.classList.toggle('active', i === idx);
      });

      const overlay = $('playerOverlay');
      const statusText = $('playerStatus');
      const sourceLabel = $('activeSourceLabel');
      const video = $('videoPlayer');

      sourceLabel.textContent = (stream.name || 'Stream').replace(/\\s+/g, ' ');
      overlay.classList.remove('hidden');
      statusText.textContent = 'Starting ' + (stream.name || 'stream').replace(/\\s+/g, ' ') + '...';
      updateExternalPlayerLinks(stream.url);

      try {
        const directUrl = await resolveDirectStreamUrl(
          stream.url,
          (msg) => { statusText.textContent = msg; },
          state.resolveAbort.signal
        );
        state.resolvedUrl = directUrl;
        updateExternalPlayerLinks(directUrl);

        video.src = directUrl;
        video.load();
        const playPromise = video.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(() => {
            overlay.classList.add('hidden');
          }).catch(() => {
            // Autoplay blocked by browser policy — hide overlay so user can tap native Play
            overlay.classList.add('hidden');
          });
        } else {
          overlay.classList.add('hidden');
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        statusText.textContent = err.message || 'Stream failed to load';
        if (autoFallback) {
          const nextIdx = streams.findIndex((s, i) => i > idx && !isLikelyMkv(s));
          if (nextIdx >= 0) {
            showToast('Trying next MP4 source...');
            playStreamAtIndex(nextIdx, true);
          }
        }
      }
    }

    async function openPlayer(sceneId, previewData = null, pushStack = true) {
      if (pushStack) {
        state.viewStack.push({
          view: state.currentView,
          entity: state.currentEntity,
          scene: state.currentScene,
        });
      }
      state.currentView = 'player';
      state.currentScene = previewData || { id: sceneId };
      state.currentStreams = [];
      state.activeStreamIndex = -1;
      updateChrome();
      window.scrollTo({ top: 0, behavior: 'instant' });

      const main = $('main');
      main.innerHTML =
        '<div class="player-view">' +
          '<div class="video-stage">' +
            '<video id="videoPlayer" controls playsinline preload="metadata" poster="' + esc(previewData?.poster || '') + '"></video>' +
            '<div id="playerOverlay" class="player-overlay">' +
              '<div class="spinner"></div>' +
              '<div id="playerStatus" style="font-size:15px;font-weight:600">Finding fastest stream...</div>' +
            '</div>' +
          '</div>' +
          '<div class="player-bar">' +
            '<div class="player-bar-top">' +
              '<div class="active-source-pill"><span class="dot-live"></span><span id="activeSourceLabel">Loading sources...</span></div>' +
              '<div class="ext-players">' +
                '<a id="extOutplayer" class="ext-btn disabled" href="#">Outplayer</a>' +
                '<a id="extVlc" class="ext-btn disabled" href="#">VLC</a>' +
                '<a id="extInfuse" class="ext-btn disabled" href="#">Infuse</a>' +
                '<a id="extDirect" class="ext-btn disabled" href="#" target="_blank" rel="noopener">Direct MP4</a>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div id="sceneDetails" class="scene-details">' +
            '<h1 class="scene-title">' + esc(previewData?.name || 'Loading...') + '</h1>' +
          '</div>' +
          '<div id="sourcesSection" class="sources-section"></div>' +
        '</div>';

      const video = $('videoPlayer');
      video.addEventListener('error', () => {
        const st = state.currentStreams[state.activeStreamIndex];
        const overlay = $('playerOverlay');
        const statusText = $('playerStatus');
        overlay.classList.remove('hidden');
        if (st && isLikelyMkv(st)) {
          statusText.textContent = 'This source is an MKV file — tap Outplayer, VLC, or Infuse below, or pick an MP4 source.';
        } else {
          statusText.textContent = 'Safari could not play this file format — tap Outplayer, VLC, or Infuse below, or pick another source.';
        }
      });

      const [metaRes, streamRes] = await Promise.all([
        apiGet('/meta/movie/' + encodeURIComponent(sceneId) + '.json').catch(() => ({ meta: null })),
        apiGet('/stream/movie/' + encodeURIComponent(sceneId) + '.json').catch(() => ({ streams: [] })),
      ]);

      const meta = metaRes.meta || previewData || { id: sceneId, name: 'Scene' };
      state.currentScene = meta;
      saveToHistory(meta);

      if (meta.poster && !video.poster) video.poster = meta.poster;

      // Render Scene Metadata + Clickable Studio / Performers / Tags
      const studioName = (meta.director && meta.director[0]) || '';
      const cast = Array.isArray(meta.cast) ? meta.cast : [];
      const tags = (Array.isArray(meta.genres) ? meta.genres : []).filter((g) => g && g !== studioName);

      let chips = '';
      if (studioName) chips += '<button class="chip studio" data-search="' + esc(studioName) + '" type="button">🎬 ' + esc(studioName) + '</button>';
      cast.forEach((p) => {
        chips += '<button class="chip performer" data-search="' + esc(p) + '" type="button">★ ' + esc(p) + '</button>';
      });
      tags.forEach((t) => {
        chips += '<button class="chip tag" data-tag="' + esc(t) + '" type="button">#' + esc(t) + '</button>';
      });

      const metaBits = [meta.releaseInfo, meta.runtime].filter(Boolean).join(' · ');
      $('sceneDetails').innerHTML =
        '<h1 class="scene-title">' + esc(meta.name || 'Untitled') + '</h1>' +
        (metaBits ? '<div class="section-sub">' + esc(metaBits) + '</div>' : '') +
        (chips ? '<div class="chips-row">' + chips + '</div>' : '') +
        (meta.description ? '<p class="scene-desc">' + esc(meta.description) + '</p>' : '');

      const streams = Array.isArray(streamRes.streams) ? streamRes.streams : [];
      state.currentStreams = streams;

      if (streams.length === 0) {
        $('playerOverlay').classList.remove('hidden');
        $('playerStatus').textContent = 'No playable streams found for this scene yet.';
        $('activeSourceLabel').textContent = '0 sources found';
        return;
      }

      $('sourcesSection').innerHTML =
        '<h3 class="sources-title">Available Sources (' + streams.length + ') — tap any to switch</h3>' +
        '<div class="sources-grid">' +
          streams.map((s, i) =>
            '<button class="source-item" data-stream-idx="' + i + '" type="button">' +
              '<div class="source-name"><span>' + esc((s.name || 'Source ' + (i + 1)).replace(/\\s+/g, ' ')) + '</span></div>' +
              '<div class="source-desc">' + esc((s.description || s.title || '').replace(/\\n/g, ' · ')) + '</div>' +
            '</button>'
          ).join('') +
        '</div>';

      const bestIdx = pickBestStreamIndex(streams);
      playStreamAtIndex(bestIdx, true);
    }

    function goBack() {
      if (state.resolveAbort) state.resolveAbort.abort();
      const prev = state.viewStack.pop();
      if (!prev || prev.view === 'grid') {
        state.currentView = 'grid';
        state.currentEntity = null;
        state.currentScene = null;
        loadGrid(true);
      } else if (prev.view === 'entity' && prev.entity) {
        openEntity(prev.entity.id, prev.entity.kind, false);
      } else if (prev.view === 'player' && prev.scene) {
        openPlayer(prev.scene.id, prev.scene, false);
      }
    }

    // Event Delegation
    $('backBtn').addEventListener('click', goBack);
    $('brandBtn').addEventListener('click', () => {
      state.viewStack = [];
      state.searchQuery = '';
      $('searchInput').value = '';
      $('searchClear').classList.remove('visible');
      state.tab = 'favorites';
      state.filter = 'All Favorites';
      loadGrid(true);
    });

    $('navBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-tab');
      if (!btn) return;
      state.viewStack = [];
      state.searchQuery = '';
      $('searchInput').value = '';
      $('searchClear').classList.remove('visible');
      state.tab = btn.dataset.tab;
      if (state.tab === 'favorites') state.filter = 'All Favorites';
      else if (state.tab === 'trending') state.filter = 'Trending';
      else if (state.tab === 'tags') state.filter = 'MILF';
      else state.filter = '';
      loadGrid(true);
    });

    $('pillsBar').addEventListener('click', (e) => {
      const studioBtn = e.target.closest('[data-studio-id]');
      if (studioBtn) {
        openEntity(studioBtn.dataset.studioId, 'studio', true);
        return;
      }
      const filterBtn = e.target.closest('[data-filter]');
      if (filterBtn) {
        state.filter = filterBtn.dataset.filter;
        loadGrid(true);
      }
    });

    $('searchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('searchInput').value.trim();
      state.viewStack = [];
      state.searchQuery = q;
      $('searchClear').classList.toggle('visible', Boolean(q));
      loadGrid(true);
    });

    $('searchInput').addEventListener('input', () => {
      $('searchClear').classList.toggle('visible', Boolean($('searchInput').value.trim()));
    });

    $('searchClear').addEventListener('click', () => {
      $('searchInput').value = '';
      $('searchClear').classList.remove('visible');
      state.searchQuery = '';
      loadGrid(true);
    });

    $('main').addEventListener('click', (e) => {
      const loadMore = e.target.closest('#loadMoreBtn');
      if (loadMore) {
        state.skip += 24;
        loadGrid(false);
        return;
      }

      const streamBtn = e.target.closest('[data-stream-idx]');
      if (streamBtn) {
        playStreamAtIndex(Number(streamBtn.dataset.streamIdx), false);
        return;
      }

      const tagChip = e.target.closest('[data-tag]');
      if (tagChip) {
        if (state.resolveAbort) state.resolveAbort.abort();
        state.viewStack = [];
        state.searchQuery = '';
        state.tab = 'tags';
        state.filter = tagChip.dataset.tag;
        loadGrid(true);
        return;
      }

      const searchChip = e.target.closest('[data-search]');
      if (searchChip) {
        if (state.resolveAbort) state.resolveAbort.abort();
        state.viewStack = [];
        state.searchQuery = searchChip.dataset.search;
        $('searchInput').value = state.searchQuery;
        $('searchClear').classList.add('visible');
        loadGrid(true);
        return;
      }

      const entityCard = e.target.closest('[data-entity-id]');
      if (entityCard) {
        openEntity(entityCard.dataset.entityId, entityCard.dataset.entityKind || 'studio', true);
        return;
      }

      const sceneCard = e.target.closest('[data-scene-id]');
      if (sceneCard) {
        const id = sceneCard.dataset.sceneId;
        const img = sceneCard.querySelector('img');
        const title = sceneCard.querySelector('.card-title');
        const badge = sceneCard.querySelector('.thumb-badge');
        openPlayer(id, {
          id,
          name: title ? title.textContent : '',
          poster: img ? img.src : '',
          releaseInfo: badge ? badge.textContent : '',
        }, true);
      }
    });

    // Boot
    updateHistoryBadge();
    loadFavoriteStudiosCache();
    loadGrid(true);
  </script>
</body>
</html>`;
}

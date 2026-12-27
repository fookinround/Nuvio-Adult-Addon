import type { ResolvedConfig } from '../types/config';

export function renderConfigurePage(config: ResolvedConfig, origin: string): string {
  const safeName = config.addonName.replace(/[<>&"]/g, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeName} — Configure Addon</title>
  <style>
    :root {
      --bg: #0d0f14;
      --card: #161a23;
      --border: #262c3a;
      --text: #e8ecf4;
      --muted: #9aa4b8;
      --accent: #e11d48;
      --accent-hover: #f43f5e;
      --input: #0f1219;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      padding: 2rem 1rem 4rem;
    }
    .container { max-width: 720px; margin: 0 auto; }
    header { margin-bottom: 1.5rem; }
    h1 { margin: 0 0 0.25rem; font-size: 1.75rem; }
    .subtitle { color: var(--muted); font-size: 0.95rem; margin: 0; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1.25rem 1.5rem;
      margin-bottom: 1.25rem;
    }
    .card h2 {
      margin: 0 0 0.75rem;
      font-size: 1.05rem;
      color: #fff;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 0.75rem;
    }
    label.check {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.92rem;
      cursor: pointer;
    }
    .field { margin-bottom: 0.85rem; }
    .field label {
      display: block;
      font-size: 0.85rem;
      color: var(--muted);
      margin-bottom: 0.3rem;
    }
    input[type="text"], input[type="password"], input[type="number"], select {
      width: 100%;
      background: var(--input);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.55rem 0.75rem;
      font-size: 0.92rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      margin-top: 1rem;
    }
    button, a.btn {
      background: var(--accent);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 0.65rem 1.15rem;
      font-size: 0.95rem;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    button:hover, a.btn:hover { background: var(--accent-hover); }
    button.secondary {
      background: #232938;
      color: var(--text);
    }
    button.secondary:hover { background: #2d3548; }
    .output {
      margin-top: 1rem;
      background: var(--input);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.75rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.82rem;
      word-break: break-all;
      color: #cbd5e1;
    }
    details summary {
      cursor: pointer;
      color: var(--muted);
      font-size: 0.9rem;
      margin-bottom: 0.75rem;
    }
    .badge {
      display: inline-block;
      background: #2b1320;
      color: #fb7185;
      border: 1px solid #881337;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 700;
      padding: 0.15rem 0.55rem;
      margin-left: 0.5rem;
      vertical-align: middle;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>${safeName} <span class="badge">18+</span></h1>
      <p class="subtitle">Nuvio &amp; Stremio Addon • ThePornDB / StashDB • NZBFinder / Treasure Maps / Prowlarr • TorBox</p>
    </header>

    <div class="card">
      <h2>Catalogs</h2>
      <div class="grid">
        <label class="check"><input type="checkbox" name="cat" value="favorites" checked /> StashDB Favorites (For You, Performers &amp; Studios)</label>
        <label class="check"><input type="checkbox" name="cat" value="scenes" checked /> Adult Scenes (with Studio filter)</label>
        <label class="check"><input type="checkbox" name="cat" value="studios" checked /> Studios &amp; Sites</label>
        <label class="check"><input type="checkbox" name="cat" value="performers" checked /> Performers / Actresses</label>
        <label class="check"><input type="checkbox" name="cat" value="movies" /> Full-Length Movies (Optional)</label>
        <label class="check"><input type="checkbox" name="cat" value="jav" /> JAV (Optional)</label>
      </div>
    </div>

    <div class="card">
      <h2>Content &amp; Niche Rules</h2>
      <div class="grid">
        <div class="field">
          <label for="contentFilter">Content Filter</label>
          <select id="contentFilter">
            <option value="straight" selected>Straight Only (Female Performers, No Male/Trans)</option>
            <option value="all">All Content (No Filtering)</option>
          </select>
        </div>
        <div class="field">
          <label for="sceneSort">Default Home Screen Sort</label>
          <select id="sceneSort">
            <option value="trending" selected>Trending</option>
            <option value="popularity">Most Popular</option>
            <option value="date">Latest Releases</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>Streaming &amp; Quality Preferences</h2>
      <div class="grid">
        <div class="field">
          <label for="minResolution">Minimum Resolution</label>
          <select id="minResolution">
            <option value="any">Any (4K → SD)</option>
            <option value="720p">720p+</option>
            <option value="1080p">1080p+</option>
            <option value="2160p">2160p / 4K Only</option>
          </select>
        </div>
        <div class="field">
          <label for="maxSizeGb">Max File Size (GB, optional)</label>
          <input type="number" id="maxSizeGb" min="1" max="100" placeholder="e.g. 15" />
        </div>
      </div>
      <div class="grid" style="margin-top: 0.5rem;">
        <label class="check"><input type="checkbox" id="cachedOnly" /> Show TorBox Cached Only (⚡)</label>
        <label class="check"><input type="checkbox" id="enableTorrents" checked /> Enable Torrent Fallback</label>
        <label class="check"><input type="checkbox" id="enableRealDebrid" checked /> Enable Real-Debrid (Torrents)</label>
        <label class="check"><input type="checkbox" id="enableProwlarr" checked /> Enable Prowlarr</label>
        <label class="check"><input type="checkbox" id="enableStashFallback" checked /> Enable StashDB Fallback</label>
        <label class="check"><input type="checkbox" id="netflixCleanMode" checked /> Netflix Clean Mode (3–5 curated streams + Auto-Play)</label>
      </div>
    </div>

    <div class="card">
      <h2>Access &amp; Optional Key Overrides</h2>
      <div class="field">
        <label for="accessToken">Private Access Token (if configured on Worker)</label>
        <input type="password" id="accessToken" placeholder="Leave blank if public or using Worker defaults" />
      </div>
      <details>
        <summary>Optional: Override API keys in manifest URL (leave blank to use Cloudflare Worker Secrets)</summary>
        <div class="grid">
          <div class="field">
            <label for="tpdbApiKey">ThePornDB API Key</label>
            <input type="password" id="tpdbApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="stashdbApiKey">StashDB API Key</label>
            <input type="password" id="stashdbApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="torboxApiKey">TorBox API Key</label>
            <input type="password" id="torboxApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="realDebridApiKey">Real-Debrid API Key</label>
            <input type="password" id="realDebridApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="nzbfinderApiKey">NZBFinder API Key</label>
            <input type="password" id="nzbfinderApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="ninjacentralUrl">NinjaCentral Newznab URL</label>
            <input type="text" id="ninjacentralUrl" placeholder="https://ninjacentral.co.za/api" />
          </div>
          <div class="field">
            <label for="ninjacentralApiKey">NinjaCentral API Key</label>
            <input type="password" id="ninjacentralApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="treasuremapsUrl">Treasure Maps Newznab URL</label>
            <input type="text" id="treasuremapsUrl" placeholder="https://.../api" />
          </div>
          <div class="field">
            <label for="treasuremapsApiKey">Treasure Maps API Key</label>
            <input type="password" id="treasuremapsApiKey" placeholder="Worker secret default" />
          </div>
          <div class="field">
            <label for="prowlarrUrl">Prowlarr URL</label>
            <input type="text" id="prowlarrUrl" placeholder="https://prowlarr.example.com" />
          </div>
          <div class="field">
            <label for="prowlarrApiKey">Prowlarr API Key</label>
            <input type="password" id="prowlarrApiKey" placeholder="Worker secret default" />
          </div>
        </div>
      </details>
    </div>

    <div class="card">
      <h2>Install in Nuvio or Stremio</h2>
      <div class="output" id="manifestUrl">${origin}/manifest.json</div>
      <div class="actions">
        <button type="button" id="copyBtn">Copy Manifest URL (Nuvio / Stremio)</button>
        <a class="btn" id="stremioBtn" href="stremio://${origin.replace(/^https?:\/\//, '')}/manifest.json">Open in Stremio</a>
      </div>
    </div>
  </div>

  <script>
    const origin = ${JSON.stringify(origin)};
    function b64url(str) {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }

    function buildUrl() {
      const catalogs = Array.from(document.querySelectorAll('input[name="cat"]:checked')).map(el => el.value);
      const cfg = {
        catalogs,
        contentFilter: document.getElementById('contentFilter').value,
        sceneSort: document.getElementById('sceneSort').value,
        cachedOnly: document.getElementById('cachedOnly').checked,
        enableTorrents: document.getElementById('enableTorrents').checked,
        enableRealDebrid: document.getElementById('enableRealDebrid').checked,
        enableProwlarr: document.getElementById('enableProwlarr').checked,
        enableStashFallback: document.getElementById('enableStashFallback').checked,
        netflixCleanMode: document.getElementById('netflixCleanMode').checked,
        minResolution: document.getElementById('minResolution').value,
      };
      const maxSize = Number(document.getElementById('maxSizeGb').value);
      if (maxSize > 0) cfg.maxSizeGb = maxSize;

      const optFields = [
        'accessToken', 'tpdbApiKey', 'stashdbApiKey', 'torboxApiKey', 'realDebridApiKey',
        'nzbfinderApiKey', 'ninjacentralUrl', 'ninjacentralApiKey',
        'treasuremapsUrl', 'treasuremapsApiKey', 'prowlarrUrl', 'prowlarrApiKey'
      ];
      for (const id of optFields) {
        const val = document.getElementById(id).value.trim();
        if (val) cfg[id] = val;
      }

      const encoded = b64url(JSON.stringify(cfg));
      const fullUrl = origin + '/' + encoded + '/manifest.json';
      document.getElementById('manifestUrl').textContent = fullUrl;
      document.getElementById('stremioBtn').href = 'stremio://' + fullUrl.replace(/^https?:\\/\\//, '');
    }

    document.querySelectorAll('input, select').forEach(el => {
      el.addEventListener('change', buildUrl);
      el.addEventListener('input', buildUrl);
    });

    document.getElementById('copyBtn').addEventListener('click', async () => {
      const url = document.getElementById('manifestUrl').textContent;
      await navigator.clipboard.writeText(url);
      const btn = document.getElementById('copyBtn');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy Manifest URL (Nuvio / Stremio)'; }, 1800);
    });

    buildUrl();
  </script>
</body>
</html>`;
}

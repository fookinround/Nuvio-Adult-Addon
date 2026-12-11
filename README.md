# Nuvio Adult Addon (Stremio & Nuvio)

A serverless **Cloudflare Workers** Stremio/Nuvio addon for adult content, featuring rich posters & metadata, native Studio and Performer browsing, parallel Newznab/Prowlarr search, and direct **TorBox** Usenet + Torrent streaming.

## Features
- **Works in both Nuvio & Stremio** via standard Stremio Addon Protocol v3 (`manifest.json`, `catalog`, `meta`, `stream`).
- **Metadata & Posters**: Primary **ThePornDB (TPDB)** integration with **StashDB** GraphQL fallback.
- **Native Studio & Performer UX**:
  - **Scenes**, **Full Movies**, and **JAV** appear as `movie` items with full posters, backgrounds, runtime, studio, and performer links.
  - **Studios** and **Performers** appear as `series` items — opening one lists their scenes as playable episodes grouped by release year.
- **Multi-Indexer Search**: Direct Newznab support for **NZBFinder** and **Treasure Maps** (adult category `6000`), plus optional **Prowlarr** (Usenet + Torrents).
- **TorBox Usenet + Torrent Playback**: Batch `checkcached` badges (`⚡ Cached` vs `☁️ Uncached`), lazy HMAC-signed `/resolve` endpoints (protecting TorBox's 60/hr create limit), and direct `302` redirects to TorBox CDN links (zero video proxying).

## Quick Start

```bash
npm install
cp .dev.vars.example .dev.vars
# Fill in your API keys in .dev.vars
npm run dev
```

Open `http://localhost:8787/configure` to customize catalogs/filters and copy your manifest URL.

## Deploying to Cloudflare Workers

Set your secrets once on Cloudflare:

```bash
npx wrangler secret put ACCESS_TOKEN
npx wrangler secret put SIGNING_SECRET
npx wrangler secret put TPDB_API_KEY
npx wrangler secret put TORBOX_API_KEY
npx wrangler secret put NZBFINDER_API_KEY
npx wrangler secret put TREASUREMAPS_URL
npx wrangler secret put TREASUREMAPS_API_KEY
# Optional:
npx wrangler secret put STASHDB_API_KEY
npx wrangler secret put PROWLARR_URL
npx wrangler secret put PROWLARR_API_KEY
```

Deploy:

```bash
npm run deploy
```

Then install `https://<your-worker>.workers.dev/<ACCESS_TOKEN>/manifest.json` (or configure via `/configure`) in **Nuvio** (`Settings → Addons → Add Addon`) or **Stremio**.

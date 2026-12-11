# PlexQueue

A lightweight, zero-dependency Node.js + SQLite web app that makes it effortless for friends and family to check what's on your **Plex** server and request movies or TV shows — with one-click approval straight into **Radarr** and **Sonarr**.

## Features

- **Zero-friction requesting**: Guests just search, type their name once (remembered in their browser), and submit — no user accounts required. Optional shared Guest Passcode.
- **No TMDB API key needed**: Searches directly via your existing **Radarr** and **Sonarr** instances (complete with posters, ratings, years, and seasons).
- **Live Plex library browser**: Dedicated **On Plex** tab showing everything currently watchable on Plex (with proxied thumbnails so your `X-Plex-Token` never leaves the server).
- **Smart status overlays**: Search results automatically badge titles as `On Plex`, `Downloading`, or `Requested` (and let others `+1` upvote pending requests instead of creating duplicates).
- **Admin PIN & 1-click dispatch**: Unlock Admin mode with a PIN to approve requests straight into Radarr/Sonarr (with default or per-request Root Folder & Quality Profile selection), deny, or sync statuses with Plex.
- **Zero external npm dependencies**: Uses Node 24's built-in `node:sqlite` and `fetch`, so Docker builds and local startup take seconds.

## Quick Start (Docker Compose)

1. Copy `.env.example` to `.env` and set your `ADMIN_PIN` (you can fill in Plex/Radarr/Sonarr in `.env` or configure them through the **Admin → Settings** UI):

   ```bash
   cp .env.example .env
   ```

2. Build and run:

   ```bash
   docker compose up -d --build
   ```

3. Open `http://localhost:3456` in your browser.
   - Click **Admin** (default PIN: `1234` unless set in `.env`) → **Settings** to connect Plex, Radarr, and Sonarr and test each connection.
   - If Plex/Radarr/Sonarr run on the same host outside Docker, use `http://host.docker.internal:<port>` or your server's LAN IP.

## Quick Start (Local Node.js)

Requires **Node.js 22.5+** (recommended: Node 24).

```bash
# Try it immediately with sample data (no servers required):
npm run demo

# Or run normally:
npm start
```

Open `http://localhost:3456`.

## Remote Access via Cloudflare Tunnel (Zero Open Ports)

1. Point your domain's nameservers to Cloudflare (Free plan).
2. In **Cloudflare Zero Trust** → *Networks* → *Tunnels* → **Create a tunnel** → **Cloudflared**.
3. Copy the tunnel token and add a **Public Hostname** (e.g. `watch.yourdomain.com`) with:
   - **Type:** `HTTP`
   - **URL:** `plexqueue:3456`
4. In `.env` on your server, set a strong `ADMIN_PIN`, optional `GUEST_PASSCODE`, and enable the tunnel:

   ```env
   COMPOSE_PROFILES=tunnel
   CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoi...
   ```

5. Start both containers:

   ```bash
   docker compose up -d --build
   ```

Auth endpoints automatically enforce rate limiting (respecting `CF-Connecting-IP`) and set `Secure` cookies over HTTPS.

## Finding Your API Keys & Plex Token

- **Radarr API Key**: Radarr → *Settings* → *General* → *Security* → *API Key*
- **Sonarr API Key**: Sonarr → *Settings* → *General* → *Security* → *API Key*
- **Plex Token (`X-Plex-Token`)**: Open any item in Plex Web → click `...` → *Get Info* → *View XML* → copy the `X-Plex-Token=...` value from the URL bar.

## Running Tests

```bash
npm test
```

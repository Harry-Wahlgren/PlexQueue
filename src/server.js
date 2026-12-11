import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEnvConfig, ROOT_DIR } from './config.js';
import { Store } from './db.js';
import { handleApiRequest, sendJson } from './routes/api.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${relPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback to index.html for unknown non-API routes
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(filePath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  });
  res.end(content);
}

export function createApp(customEnvConfig = null) {
  const envConfig = customEnvConfig || getEnvConfig();
  const store = new Store(envConfig.dbPath, envConfig);

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || 'localhost';
      const urlObj = new URL(req.url || '/', `http://${host}`);

      if (urlObj.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, urlObj, store);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }

      serveStatic(req, res, urlObj.pathname);
    } catch (err) {
      const status = err.statusCode || 500;
      if (!res.headersSent) {
        sendJson(res, status, { error: err.message || 'Internal Server Error' });
      }
    }
  });

  return {
    server,
    store,
    envConfig,
    async listen(port = envConfig.port, host = envConfig.host) {
      return new Promise((resolve) => {
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    async close() {
      return new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      });
    },
  };
}

// Start directly when executed as main module
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const app = createApp();
  app.listen().then((addr) => {
    const settings = app.store.getSettings();
    const displayHost = addr.address === '0.0.0.0' ? 'localhost' : addr.address;
    console.log(`\n  ${settings.appTitle} running at http://${displayHost}:${addr.port}`);
    console.log(`  Database: ${app.envConfig.dbPath}`);
    if (settings.demoMode) {
      console.log('  Demo Mode: ENABLED (sample catalog & Plex library active)');
    }
    console.log(`  Default Admin PIN: ${process.env.ADMIN_PIN ? '(from ADMIN_PIN env)' : '1234 (change in Admin → Settings)'}\n`);
  });

  const shutdown = () => {
    console.log('\nShutting down gracefully...');
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

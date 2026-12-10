import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Lightweight .env loader (no external dependencies).
 * Existing process.env values always take precedence.
 */
export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

export function getEnvConfig() {
  const dataDir = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
  return {
    port: Number(process.env.PORT || 3456),
    host: process.env.HOST || '0.0.0.0',
    dataDir,
    dbPath: process.env.DB_PATH || path.join(dataDir, 'plexqueue.db'),
    sessionSecret: process.env.SESSION_SECRET || '',
    demoMode: process.env.DEMO_MODE === 'true' || process.env.DEMO_MODE === '1',
    defaults: {
      appTitle: process.env.APP_TITLE || 'PlexQueue',
      adminPin: process.env.ADMIN_PIN || '1234',
      guestPasscode: process.env.GUEST_PASSCODE || '',
      autoApprove: process.env.AUTO_APPROVE === 'true' || process.env.AUTO_APPROVE === '1',
      plexUrl: normalizeUrl(process.env.PLEX_URL || ''),
      plexToken: process.env.PLEX_TOKEN || '',
      radarrUrl: normalizeUrl(process.env.RADARR_URL || ''),
      radarrApiKey: process.env.RADARR_API_KEY || '',
      radarrRootFolder: process.env.RADARR_ROOT_FOLDER || '',
      radarrQualityProfileId: process.env.RADARR_QUALITY_PROFILE_ID ? Number(process.env.RADARR_QUALITY_PROFILE_ID) : null,
      sonarrUrl: normalizeUrl(process.env.SONARR_URL || ''),
      sonarrApiKey: process.env.SONARR_API_KEY || '',
      sonarrRootFolder: process.env.SONARR_ROOT_FOLDER || '',
      sonarrQualityProfileId: process.env.SONARR_QUALITY_PROFILE_ID ? Number(process.env.SONARR_QUALITY_PROFILE_ID) : null,
    },
  };
}

export function normalizeUrl(url) {
  if (!url) return '';
  return String(url).trim().replace(/\/+$/, '');
}

export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(12, value.length - 4))}${value.slice(-4)}`;
}

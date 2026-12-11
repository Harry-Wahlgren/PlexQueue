import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { normalizeUrl } from './config.js';

export class Store {
  constructor(dbPath, envConfig) {
    this.dbPath = dbPath;
    this.envConfig = envConfig;

    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.ensureSessionSecret();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
        external_id TEXT NOT NULL,
        imdb_id TEXT DEFAULT '',
        title TEXT NOT NULL,
        year INTEGER,
        overview TEXT DEFAULT '',
        poster_url TEXT DEFAULT '',
        seasons_json TEXT DEFAULT '"all"',
        requested_by TEXT NOT NULL,
        note TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'available', 'denied')),
        admin_note TEXT DEFAULT '',
        arr_id INTEGER,
        votes INTEGER NOT NULL DEFAULT 1,
        voters_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
      CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_requests_external ON requests(media_type, external_id);
    `);

    // Migrate older DBs that had UNIQUE(media_type, external_id) so multiple TV season requests work
    const tableSql = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'requests'")
      .get()?.sql;
    if (tableSql && /UNIQUE\s*\(\s*media_type\s*,\s*external_id\s*\)/i.test(tableSql)) {
      this.db.exec(`
        BEGIN TRANSACTION;
        ALTER TABLE requests RENAME TO requests_legacy;
        CREATE TABLE requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
          external_id TEXT NOT NULL,
          imdb_id TEXT DEFAULT '',
          title TEXT NOT NULL,
          year INTEGER,
          overview TEXT DEFAULT '',
          poster_url TEXT DEFAULT '',
          seasons_json TEXT DEFAULT '"all"',
          requested_by TEXT NOT NULL,
          note TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'available', 'denied')),
          admin_note TEXT DEFAULT '',
          arr_id INTEGER,
          votes INTEGER NOT NULL DEFAULT 1,
          voters_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO requests SELECT * FROM requests_legacy;
        DROP TABLE requests_legacy;
        CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
        CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_requests_external ON requests(media_type, external_id);
        COMMIT;
      `);
    }

    // Add release metadata columns cleanly for existing databases
    const cols = new Set(
      this.db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name)
    );
    if (!cols.has('release_status')) {
      this.db.exec("ALTER TABLE requests ADD COLUMN release_status TEXT DEFAULT ''");
    }
    if (!cols.has('release_date')) {
      this.db.exec("ALTER TABLE requests ADD COLUMN release_date TEXT DEFAULT ''");
    }
    if (!cols.has('digital_release')) {
      this.db.exec("ALTER TABLE requests ADD COLUMN digital_release TEXT DEFAULT ''");
    }
  }

  ensureSessionSecret() {
    if (this.envConfig.sessionSecret) {
      this._sessionSecret = this.envConfig.sessionSecret;
      return;
    }
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('__session_secret');
    if (row?.value) {
      this._sessionSecret = row.value;
    } else {
      const secret = crypto.randomBytes(32).toString('hex');
      this.setRawSetting('__session_secret', secret);
      this._sessionSecret = secret;
    }
  }

  getSessionSecret() {
    return this._sessionSecret;
  }

  setRawSetting(key, value) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, String(value), now);
  }

  getAllRawSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = {};
    for (const row of rows) {
      map[row.key] = row.value;
    }
    return map;
  }

  /**
   * Returns effective runtime settings: SQLite overrides take precedence over env defaults.
   */
  getSettings() {
    const saved = this.getAllRawSettings();
    const d = this.envConfig.defaults;

    const getStr = (key, fallback) => (saved[key] !== undefined ? saved[key] : fallback);
    const getBool = (key, fallback) => {
      if (saved[key] === undefined) return Boolean(fallback);
      return saved[key] === 'true' || saved[key] === '1';
    };
    const getNum = (key, fallback) => {
      if (saved[key] === undefined) return fallback;
      if (saved[key] === '' || saved[key] === 'null') return null;
      const n = Number(saved[key]);
      return Number.isFinite(n) ? n : fallback;
    };

    return {
      appTitle: getStr('appTitle', d.appTitle) || 'PlexQueue',
      adminPin: getStr('adminPin', d.adminPin) || '1234',
      guestPasscode: getStr('guestPasscode', d.guestPasscode),
      autoApprove: getBool('autoApprove', d.autoApprove),
      demoMode: getBool('demoMode', this.envConfig.demoMode),
      plexUrl: normalizeUrl(getStr('plexUrl', d.plexUrl)),
      plexToken: getStr('plexToken', d.plexToken),
      radarrUrl: normalizeUrl(getStr('radarrUrl', d.radarrUrl)),
      radarrApiKey: getStr('radarrApiKey', d.radarrApiKey),
      radarrRootFolder: getStr('radarrRootFolder', d.radarrRootFolder),
      radarrQualityProfileId: getNum('radarrQualityProfileId', d.radarrQualityProfileId),
      sonarrUrl: normalizeUrl(getStr('sonarrUrl', d.sonarrUrl)),
      sonarrApiKey: getStr('sonarrApiKey', d.sonarrApiKey),
      sonarrRootFolder: getStr('sonarrRootFolder', d.sonarrRootFolder),
      sonarrQualityProfileId: getNum('sonarrQualityProfileId', d.sonarrQualityProfileId),
    };
  }

  updateSettings(patch) {
    const allowedStringKeys = [
      'appTitle',
      'adminPin',
      'guestPasscode',
      'plexUrl',
      'plexToken',
      'radarrUrl',
      'radarrApiKey',
      'radarrRootFolder',
      'sonarrUrl',
      'sonarrApiKey',
      'sonarrRootFolder',
    ];
    const allowedBoolKeys = ['autoApprove', 'demoMode'];
    const allowedNumKeys = ['radarrQualityProfileId', 'sonarrQualityProfileId'];

    for (const key of allowedStringKeys) {
      if (patch[key] !== undefined && patch[key] !== null) {
        // Ignore masked placeholder values for secret fields
        const isSecret = ['plexToken', 'radarrApiKey', 'sonarrApiKey', 'adminPin'].includes(key);
        if (isSecret && String(patch[key]).includes('•')) {
          continue;
        }
        if (key === 'adminPin' && !String(patch[key]).trim()) {
          continue;
        }
        const val = ['plexUrl', 'radarrUrl', 'sonarrUrl'].includes(key)
          ? normalizeUrl(patch[key])
          : String(patch[key]).trim();
        this.setRawSetting(key, val);
      }
    }

    for (const key of allowedBoolKeys) {
      if (patch[key] !== undefined) {
        this.setRawSetting(key, patch[key] ? 'true' : 'false');
      }
    }

    for (const key of allowedNumKeys) {
      if (patch[key] !== undefined) {
        const val = patch[key] === '' || patch[key] === null ? '' : String(Number(patch[key]));
        this.setRawSetting(key, val);
      }
    }

    return this.getSettings();
  }

  formatRequest(row) {
    if (!row) return null;
    let seasons = 'all';
    let voters = [];
    try {
      seasons = JSON.parse(row.seasons_json || '"all"');
    } catch {
      seasons = 'all';
    }
    try {
      voters = JSON.parse(row.voters_json || '[]');
    } catch {
      voters = [];
    }
    return {
      id: row.id,
      mediaType: row.media_type,
      externalId: row.external_id,
      imdbId: row.imdb_id || '',
      title: row.title,
      year: row.year || null,
      overview: row.overview || '',
      posterUrl: row.poster_url || '',
      seasons,
      requestedBy: row.requested_by,
      note: row.note || '',
      status: row.status,
      adminNote: row.admin_note || '',
      arrId: row.arr_id || null,
      votes: row.votes || 1,
      voters,
      releaseStatus: row.release_status || '',
      releaseDate: row.release_date || '',
      digitalRelease: row.digital_release || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRequests(status = null) {
    let rows;
    if (status && ['pending', 'approved', 'available', 'denied'].includes(status)) {
      rows = this.db
        .prepare('SELECT * FROM requests WHERE status = ? ORDER BY votes DESC, created_at DESC')
        .all(status);
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM requests
           ORDER BY
             CASE status
               WHEN 'pending' THEN 0
               WHEN 'approved' THEN 1
               WHEN 'available' THEN 2
               ELSE 3
             END,
             votes DESC,
             created_at DESC`
        )
        .all();
    }
    return rows.map((r) => this.formatRequest(r));
  }

  getRequestById(id) {
    const row = this.db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(id));
    return this.formatRequest(row);
  }

  getRequestsByExternal(mediaType, externalId) {
    const rows = this.db
      .prepare('SELECT * FROM requests WHERE media_type = ? AND external_id = ? ORDER BY created_at DESC')
      .all(mediaType, String(externalId));
    return rows.map((r) => this.formatRequest(r));
  }

  getRequestByExternal(mediaType, externalId) {
    return this.getRequestsByExternal(mediaType, externalId)[0] || null;
  }

  createOrBumpRequest({
    mediaType,
    externalId,
    imdbId = '',
    title,
    year = null,
    overview = '',
    posterUrl = '',
    seasons = 'all',
    requestedBy,
    note = '',
    releaseStatus = '',
    releaseDate = '',
    digitalRelease = '',
  }) {
    const extId = String(externalId);
    const existingList = this.getRequestsByExternal(mediaType, extId);
    const now = new Date().toISOString();
    const cleanName = String(requestedBy || 'Guest').trim().slice(0, 60) || 'Guest';

    // Normalize TV seasons array (sorted unique positive integers, or 'all')
    let normalizedSeasons = 'all';
    if (mediaType === 'tv' && Array.isArray(seasons)) {
      const nums = Array.from(
        new Set(seasons.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))
      ).sort((a, b) => a - b);
      if (nums.length > 0) normalizedSeasons = nums;
    }

    if (mediaType === 'movie') {
      const pending = existingList.find((r) => r.status === 'pending');
      if (pending) {
        const upvoted = this.upvoteRequest(pending.id, cleanName);
        return { request: upvoted.request, created: false, upvoted: upvoted.added };
      }
      const active = existingList.find((r) => r.status === 'approved' || r.status === 'available');
      if (active) {
        return { request: active, created: false, upvoted: false };
      }
      const denied = existingList.find((r) => r.status === 'denied');
      if (denied) {
        this.db
          .prepare(
            `UPDATE requests
             SET status = 'pending', requested_by = ?, note = ?, admin_note = '',
                 seasons_json = '"all"', votes = 1, voters_json = ?,
                 release_status = ?, release_date = ?, digital_release = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            cleanName,
            String(note || '').trim().slice(0, 300),
            JSON.stringify([cleanName]),
            String(releaseStatus || ''),
            String(releaseDate || ''),
            String(digitalRelease || ''),
            now,
            denied.id
          );
        return { request: this.getRequestById(denied.id), created: true, upvoted: false };
      }
    } else {
      // TV show: support partial season requests even if earlier seasons are already available/approved/pending
      const pendingList = existingList.filter((r) => r.status === 'pending');
      const pendingAll = pendingList.find((r) => r.seasons === 'all');
      if (pendingAll) {
        const upvoted = this.upvoteRequest(pendingAll.id, cleanName);
        return { request: upvoted.request, created: false, upvoted: upvoted.added };
      }

      if (Array.isArray(normalizedSeasons)) {
        // Check if an existing pending request already covers every requested season
        const covering = pendingList.find(
          (r) =>
            Array.isArray(r.seasons) &&
            normalizedSeasons.every((s) => r.seasons.includes(s))
        );
        if (covering) {
          const upvoted = this.upvoteRequest(covering.id, cleanName);
          return { request: upvoted.request, created: false, upvoted: upvoted.added };
        }
        // Filter out seasons already sitting in other pending requests so we don't duplicate
        const alreadyPendingSeasons = new Set(
          pendingList.flatMap((r) => (Array.isArray(r.seasons) ? r.seasons : []))
        );
        const netNew = normalizedSeasons.filter((s) => !alreadyPendingSeasons.has(s));
        if (netNew.length === 0 && pendingList[0]) {
          const upvoted = this.upvoteRequest(pendingList[0].id, cleanName);
          return { request: upvoted.request, created: false, upvoted: upvoted.added };
        }
        if (netNew.length > 0) {
          normalizedSeasons = netNew;
        }
      }
    }

    const result = this.db
      .prepare(
        `INSERT INTO requests (
           media_type, external_id, imdb_id, title, year, overview, poster_url,
           seasons_json, requested_by, note, status, votes, voters_json,
           release_status, release_date, digital_release, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mediaType,
        extId,
        String(imdbId || ''),
        String(title || '').trim(),
        year ? Number(year) : null,
        String(overview || '').slice(0, 2000),
        String(posterUrl || ''),
        JSON.stringify(normalizedSeasons),
        cleanName,
        String(note || '').trim().slice(0, 300),
        JSON.stringify([cleanName]),
        String(releaseStatus || ''),
        String(releaseDate || ''),
        String(digitalRelease || ''),
        now,
        now
      );

    return {
      request: this.getRequestById(Number(result.lastInsertRowid)),
      created: true,
      upvoted: false,
    };
  }

  updateRequestReleaseInfo(id, { releaseStatus = '', releaseDate = '', digitalRelease = '' }) {
    this.db
      .prepare(
        `UPDATE requests
         SET release_status = ?, release_date = ?, digital_release = ?
         WHERE id = ?`
      )
      .run(
        String(releaseStatus || ''),
        String(releaseDate || ''),
        String(digitalRelease || ''),
        Number(id)
      );
    return this.getRequestById(id);
  }

  upvoteRequest(id, voterName) {
    const req = this.getRequestById(id);
    if (!req) return null;
    const cleanName = String(voterName || 'Guest').trim().slice(0, 60) || 'Guest';
    const lower = cleanName.toLowerCase();
    const already = req.voters.some((v) => String(v).toLowerCase() === lower);
    if (already) {
      return { request: req, added: false };
    }
    const nextVoters = [...req.voters, cleanName];
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE requests SET votes = ?, voters_json = ?, updated_at = ? WHERE id = ?')
      .run(nextVoters.length, JSON.stringify(nextVoters), now, req.id);
    return { request: this.getRequestById(req.id), added: true };
  }

  updateRequestStatus(id, { status, adminNote, arrId }) {
    const req = this.getRequestById(id);
    if (!req) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE requests
         SET status = ?, admin_note = ?, arr_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        status ?? req.status,
        adminNote !== undefined ? String(adminNote).trim().slice(0, 300) : req.adminNote,
        arrId !== undefined ? arrId : req.arrId,
        now,
        req.id
      );
    return this.getRequestById(req.id);
  }

  deleteRequest(id) {
    const result = this.db.prepare('DELETE FROM requests WHERE id = ?').run(Number(id));
    return result.changes > 0;
  }

  close() {
    this.db.close();
  }
}

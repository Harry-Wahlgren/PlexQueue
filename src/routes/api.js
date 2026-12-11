import {
  ADMIN_COOKIE,
  GUEST_COOKIE,
  checkAuthRateLimit,
  clearAuthFailures,
  getAuthState,
  hashShort,
  isHttpsRequest,
  recordAuthFailure,
  safeCompare,
  serializeCookie,
  signToken,
} from '../auth.js';
import { maskSecret } from '../config.js';
import { fetchPlexThumb, testPlexConnection } from '../services/plex.js';
import { addMovieToRadarr, getRadarrOptions, testRadarrConnection } from '../services/radarr.js';
import { addSeriesToSonarr, getSonarrOptions, testSonarrConnection } from '../services/sonarr.js';
import {
  getActiveDownloads,
  getLibraryView,
  getTvDetailsForLibraryItem,
  invalidateAllCaches,
  syncRequestsWithMedia,
  unifiedSearch,
} from '../services/sync.js';

export function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(body);
}

export async function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function approveAndDispatch(store, request, options = {}) {
  const settings = store.getSettings();
  const isMovie = request.mediaType === 'movie';
  const hasArr = isMovie
    ? Boolean(settings.radarrUrl && settings.radarrApiKey)
    : Boolean(settings.sonarrUrl && settings.sonarrApiKey);

  // If Demo Mode and real Arr isn't configured, simulate successful push
  if (settings.demoMode && !hasArr) {
    const updated = store.updateRequestStatus(request.id, {
      status: 'approved',
      adminNote: options.adminNote ?? request.adminNote,
      arrId: Math.floor(1000 + Math.random() * 9000),
    });
    return {
      request: updated,
      dispatched: true,
      simulated: true,
      message: `Approved in Demo Mode (would send to ${isMovie ? 'Radarr' : 'Sonarr'})`,
    };
  }

  // Option to approve manually without pushing to Radarr/Sonarr
  if (options.skipArr) {
    const updated = store.updateRequestStatus(request.id, {
      status: 'approved',
      adminNote: options.adminNote ?? request.adminNote,
    });
    return {
      request: updated,
      dispatched: false,
      message: 'Marked as approved without sending to Radarr/Sonarr',
    };
  }

  let arrResult;
  if (isMovie) {
    arrResult = await addMovieToRadarr(settings, {
      tmdbId: request.externalId,
      qualityProfileId: options.qualityProfileId,
      rootFolderPath: options.rootFolderPath,
    });
  } else {
    arrResult = await addSeriesToSonarr(settings, {
      tvdbId: request.externalId,
      qualityProfileId: options.qualityProfileId,
      rootFolderPath: options.rootFolderPath,
      seasons: options.seasons ?? request.seasons,
    });
  }

  const nextStatus = arrResult.hasFile ? 'available' : 'approved';
  const updated = store.updateRequestStatus(request.id, {
    status: nextStatus,
    adminNote: options.adminNote ?? request.adminNote,
    arrId: arrResult.arrId,
  });

  const targetName = isMovie ? 'Radarr' : 'Sonarr';
  let message;
  if (arrResult.alreadyExists && arrResult.updatedSeasons?.length) {
    const sLabel =
      arrResult.updatedSeasons.length === 1
        ? `Season ${arrResult.updatedSeasons[0]}`
        : `Seasons ${arrResult.updatedSeasons.join(', ')}`;
    message = arrResult.hasFile
      ? `${sLabel} already downloaded in ${targetName}`
      : `Updated in ${targetName}: monitoring ${sLabel} and searching now!`;
  } else if (arrResult.alreadyExists) {
    message = `Already in ${targetName}${arrResult.hasFile ? ' (downloaded)' : ' (monitored)'}`;
  } else {
    message = `Sent to ${targetName} and searching now!`;
  }

  return {
    request: updated,
    dispatched: true,
    alreadyExists: arrResult.alreadyExists,
    message,
  };
}

export async function handleApiRequest(req, res, urlObj, store) {
  const pathname = urlObj.pathname;
  const method = req.method;

  // Healthcheck
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
  }

  const auth = getAuthState(req, store);
  const settings = store.getSettings();

  // Bootstrap metadata (always accessible so login screen knows title & passcode state)
  if (method === 'GET' && pathname === '/api/bootstrap') {
    const allReqs = auth.isGuestAuthorized ? store.listRequests() : [];
    const counts = { pending: 0, approved: 0, available: 0, denied: 0, total: allReqs.length };
    for (const r of allReqs) {
      if (counts[r.status] !== undefined) counts[r.status]++;
    }
    const configured = {
      plex: Boolean(settings.plexUrl && settings.plexToken),
      radarr: Boolean(settings.radarrUrl && settings.radarrApiKey),
      sonarr: Boolean(settings.sonarrUrl && settings.sonarrApiKey),
    };
    return sendJson(res, 200, {
      appTitle: settings.appTitle,
      auth,
      configured,
      demoMode: settings.demoMode,
      autoApprove: settings.autoApprove,
      counts,
    });
  }

  // Guest passcode login
  if (method === 'POST' && pathname === '/api/auth/guest') {
    const limit = checkAuthRateLimit(req, 'guest');
    if (limit.blocked) {
      return sendJson(
        res,
        429,
        { error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
    }
    const body = await readJsonBody(req);
    if (!settings.guestPasscode) {
      return sendJson(res, 200, { ok: true });
    }
    if (!safeCompare(String(body.passcode || '').trim(), settings.guestPasscode)) {
      recordAuthFailure(req, 'guest');
      return sendJson(res, 401, { error: 'Incorrect passcode' });
    }
    clearAuthFailures(req, 'guest');
    const secret = store.getSessionSecret();
    const token = signToken(
      {
        role: 'guest',
        codeHash: hashShort(settings.guestPasscode, secret),
        exp: Date.now() + 1000 * 60 * 60 * 24 * 60,
      },
      secret
    );
    return sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': serializeCookie(GUEST_COOKIE, token, {
          maxAge: 60 * 60 * 24 * 60,
          secure: isHttpsRequest(req),
        }),
      }
    );
  }

  // Admin PIN login
  if (method === 'POST' && pathname === '/api/auth/admin') {
    const limit = checkAuthRateLimit(req, 'admin');
    if (limit.blocked) {
      return sendJson(
        res,
        429,
        { error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
    }
    const body = await readJsonBody(req);
    if (!safeCompare(String(body.pin || '').trim(), settings.adminPin)) {
      recordAuthFailure(req, 'admin');
      return sendJson(res, 401, { error: 'Incorrect Admin PIN' });
    }
    clearAuthFailures(req, 'admin');
    const secret = store.getSessionSecret();
    const token = signToken(
      {
        role: 'admin',
        pinHash: hashShort(settings.adminPin, secret),
        exp: Date.now() + 1000 * 60 * 60 * 24 * 14,
      },
      secret
    );
    return sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': serializeCookie(ADMIN_COOKIE, token, {
          maxAge: 60 * 60 * 24 * 14,
          secure: isHttpsRequest(req),
        }),
      }
    );
  }

  // Logout
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const body = await readJsonBody(req);
    const secure = isHttpsRequest(req);
    const cookies = [serializeCookie(ADMIN_COOKIE, '', { maxAge: 0, secure })];
    if (body.all) {
      cookies.push(serializeCookie(GUEST_COOKIE, '', { maxAge: 0, secure }));
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookies });
  }

  // All remaining routes require guest authorization (if a guest passcode is set)
  if (!auth.isGuestAuthorized) {
    return sendJson(res, 401, { error: 'Passcode required', code: 'GUEST_AUTH_REQUIRED' });
  }

  // Plex poster thumbnail proxy
  if (method === 'GET' && pathname === '/api/plex/thumb') {
    const thumbPath = urlObj.searchParams.get('path') || '';
    const img = await fetchPlexThumb(settings, thumbPath);
    if (img.status !== 200) {
      res.writeHead(img.status || 404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': img.contentType,
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(img.body);
    return;
  }

  // Unified Search (Radarr + Sonarr + Plex availability overlay)
  if (method === 'GET' && pathname === '/api/search') {
    const q = urlObj.searchParams.get('q') || '';
    const type = urlObj.searchParams.get('type') || 'all';
    const data = await unifiedSearch(store, q, type);
    return sendJson(res, 200, data);
  }

  // Plex / Library browser
  if (method === 'GET' && pathname === '/api/library') {
    const forceRefresh = urlObj.searchParams.get('refresh') === '1';
    try {
      const data = await getLibraryView(store, { forceRefresh });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // Enriched TV show season breakdown for an item clicked in the "On Plex" tab
  if (method === 'GET' && pathname === '/api/library/tv-details') {
    const tvdbId = urlObj.searchParams.get('tvdbId') || '';
    const imdbId = urlObj.searchParams.get('imdbId') || '';
    const title = urlObj.searchParams.get('title') || '';
    const year = urlObj.searchParams.get('year') || null;
    try {
      const data = await getTvDetailsForLibraryItem(store, { tvdbId, imdbId, title, year });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // Active downloads from Radarr & Sonarr queues
  if (method === 'GET' && pathname === '/api/downloads') {
    try {
      const data = await getActiveDownloads(store);
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // List requests
  if (method === 'GET' && pathname === '/api/requests') {
    const status = urlObj.searchParams.get('status') || null;
    const requests = store.listRequests(status);
    return sendJson(res, 200, { requests });
  }

  // Create request
  if (method === 'POST' && pathname === '/api/requests') {
    const body = await readJsonBody(req);
    const mediaType = body.mediaType;
    if (!['movie', 'tv'].includes(mediaType)) {
      return sendJson(res, 400, { error: 'mediaType must be "movie" or "tv"' });
    }
    if (!body.externalId || !body.title) {
      return sendJson(res, 400, { error: 'externalId and title are required' });
    }
    const requestedBy = String(body.requestedBy || '').trim();
    if (!requestedBy) {
      return sendJson(res, 400, { error: 'Please enter your name' });
    }

    const result = store.createOrBumpRequest({
      mediaType,
      externalId: String(body.externalId),
      imdbId: body.imdbId || '',
      title: body.title,
      year: body.year || null,
      overview: body.overview || '',
      posterUrl: body.posterUrl || '',
      seasons: body.seasons ?? 'all',
      requestedBy,
      note: body.note || '',
      releaseStatus: body.releaseStatus || '',
      releaseDate: body.releaseDate || '',
      digitalRelease: body.digitalRelease || '',
    });

    // If auto-approve is enabled and this is a brand-new pending request, dispatch immediately
    if (result.created && settings.autoApprove && result.request.status === 'pending') {
      try {
        const dispatch = await approveAndDispatch(store, result.request);
        return sendJson(res, 201, {
          ...result,
          request: dispatch.request,
          autoApproved: true,
          message: dispatch.message,
        });
      } catch (err) {
        return sendJson(res, 201, {
          ...result,
          autoApproved: false,
          warning: `Saved as pending (auto-approve failed: ${err.message})`,
        });
      }
    }

    return sendJson(res, result.created ? 201 : 200, result);
  }

  // Upvote request
  const upvoteMatch = pathname.match(/^\/api\/requests\/(\d+)\/upvote$/);
  if (method === 'POST' && upvoteMatch) {
    const id = Number(upvoteMatch[1]);
    const body = await readJsonBody(req);
    const voterName = String(body.voterName || '').trim();
    if (!voterName) {
      return sendJson(res, 400, { error: 'Enter your name to upvote' });
    }
    const result = store.upvoteRequest(id, voterName);
    if (!result) return sendJson(res, 404, { error: 'Request not found' });
    return sendJson(res, 200, result);
  }

  // Allow enabling Demo Mode easily during initial unconfigured setup
  if (method === 'POST' && pathname === '/api/demo/enable') {
    const anyConfigured = Boolean(
      (settings.plexUrl && settings.plexToken) ||
        (settings.radarrUrl && settings.radarrApiKey) ||
        (settings.sonarrUrl && settings.sonarrApiKey)
    );
    if (anyConfigured && !auth.isAdmin) {
      return sendJson(res, 403, { error: 'Admin access required' });
    }
    store.updateSettings({ demoMode: true });
    invalidateAllCaches();
    return sendJson(res, 200, { ok: true, demoMode: true });
  }

  // --- ADMIN ROUTES ---
  const approveMatch = pathname.match(/^\/api\/requests\/(\d+)\/approve$/);
  const denyMatch = pathname.match(/^\/api\/requests\/(\d+)\/deny$/);
  const deleteMatch = pathname.match(/^\/api\/requests\/(\d+)$/);
  const testMatch = pathname.match(/^\/api\/admin\/test\/(plex|radarr|sonarr)$/);

  const isAdminRoute =
    Boolean(approveMatch || denyMatch || deleteMatch || testMatch) ||
    pathname.startsWith('/api/admin/');

  if (isAdminRoute && !auth.isAdmin) {
    return sendJson(res, 403, { error: 'Admin PIN required', code: 'ADMIN_REQUIRED' });
  }

  if (method === 'POST' && approveMatch) {
    const id = Number(approveMatch[1]);
    const request = store.getRequestById(id);
    if (!request) return sendJson(res, 404, { error: 'Request not found' });
    const body = await readJsonBody(req);
    try {
      const result = await approveAndDispatch(store, request, {
        qualityProfileId: body.qualityProfileId ? Number(body.qualityProfileId) : undefined,
        rootFolderPath: body.rootFolderPath || undefined,
        seasons: body.seasons,
        adminNote: body.adminNote,
        skipArr: Boolean(body.skipArr),
      });
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (method === 'POST' && denyMatch) {
    const id = Number(denyMatch[1]);
    const body = await readJsonBody(req);
    const updated = store.updateRequestStatus(id, {
      status: 'denied',
      adminNote: body.adminNote || '',
    });
    if (!updated) return sendJson(res, 404, { error: 'Request not found' });
    return sendJson(res, 200, { request: updated });
  }

  if (method === 'DELETE' && deleteMatch) {
    const id = Number(deleteMatch[1]);
    const deleted = store.deleteRequest(id);
    if (!deleted) return sendJson(res, 404, { error: 'Request not found' });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/admin/settings') {
    return sendJson(res, 200, {
      settings: {
        appTitle: settings.appTitle,
        guestPasscode: settings.guestPasscode,
        autoApprove: settings.autoApprove,
        demoMode: settings.demoMode,
        hasAdminPin: Boolean(settings.adminPin),
        plexUrl: settings.plexUrl,
        plexToken: maskSecret(settings.plexToken),
        hasPlexToken: Boolean(settings.plexToken),
        radarrUrl: settings.radarrUrl,
        radarrApiKey: maskSecret(settings.radarrApiKey),
        hasRadarrApiKey: Boolean(settings.radarrApiKey),
        radarrRootFolder: settings.radarrRootFolder,
        radarrQualityProfileId: settings.radarrQualityProfileId,
        sonarrUrl: settings.sonarrUrl,
        sonarrApiKey: maskSecret(settings.sonarrApiKey),
        hasSonarrApiKey: Boolean(settings.sonarrApiKey),
        sonarrRootFolder: settings.sonarrRootFolder,
        sonarrQualityProfileId: settings.sonarrQualityProfileId,
      },
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/settings') {
    const body = await readJsonBody(req);
    const prevPin = settings.adminPin;
    const updated = store.updateSettings(body);
    invalidateAllCaches();

    const extraHeaders = {};
    // Refresh admin cookie if admin changed PIN so they stay logged in
    if (updated.adminPin !== prevPin) {
      const secret = store.getSessionSecret();
      const token = signToken(
        {
          role: 'admin',
          pinHash: hashShort(updated.adminPin, secret),
          exp: Date.now() + 1000 * 60 * 60 * 24 * 14,
        },
        secret
      );
      extraHeaders['Set-Cookie'] = serializeCookie(ADMIN_COOKIE, token, {
        maxAge: 60 * 60 * 24 * 14,
        secure: isHttpsRequest(req),
      });
    }

    return sendJson(res, 200, { ok: true }, extraHeaders);
  }

  if (method === 'POST' && testMatch) {
    const service = testMatch[1];
    const body = await readJsonBody(req);
    try {
      if (service === 'plex') {
        const url = body.url || settings.plexUrl;
        const token =
          body.token && !String(body.token).includes('•') ? body.token : settings.plexToken;
        const info = await testPlexConnection(url, token);
        return sendJson(res, 200, { ok: true, ...info });
      }
      if (service === 'radarr') {
        const url = body.url || settings.radarrUrl;
        const apiKey =
          body.apiKey && !String(body.apiKey).includes('•') ? body.apiKey : settings.radarrApiKey;
        const info = await testRadarrConnection(url, apiKey);
        return sendJson(res, 200, { ok: true, ...info });
      }
      if (service === 'sonarr') {
        const url = body.url || settings.sonarrUrl;
        const apiKey =
          body.apiKey && !String(body.apiKey).includes('•') ? body.apiKey : settings.sonarrApiKey;
        const info = await testSonarrConnection(url, apiKey);
        return sendJson(res, 200, { ok: true, ...info });
      }
    } catch (err) {
      const detail = err?.cause?.message || err?.cause?.code || '';
      const msg = detail && detail !== err.message ? `${err.message} (${detail})` : err.message;
      return sendJson(res, 400, { ok: false, error: msg });
    }
  }

  if (method === 'GET' && pathname === '/api/admin/arr-options') {
    const [radarr, sonarr] = await Promise.all([
      getRadarrOptions(settings).catch((err) => ({
        configured: Boolean(settings.radarrUrl && settings.radarrApiKey),
        error: err.message,
        qualityProfiles: [],
        rootFolders: [],
      })),
      getSonarrOptions(settings).catch((err) => ({
        configured: Boolean(settings.sonarrUrl && settings.sonarrApiKey),
        error: err.message,
        qualityProfiles: [],
        rootFolders: [],
      })),
    ]);
    return sendJson(res, 200, {
      radarr: {
        ...radarr,
        defaultRootFolder: settings.radarrRootFolder,
        defaultQualityProfileId: settings.radarrQualityProfileId,
      },
      sonarr: {
        ...sonarr,
        defaultRootFolder: settings.sonarrRootFolder,
        defaultQualityProfileId: settings.sonarrQualityProfileId,
      },
    });
  }

  if (method === 'POST' && pathname === '/api/admin/sync') {
    const summary = await syncRequestsWithMedia(store);
    return sendJson(res, 200, { ok: true, ...summary });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

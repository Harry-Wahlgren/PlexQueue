import crypto from 'node:crypto';

export const ADMIN_COOKIE = 'pq_admin';
export const GUEST_COOKIE = 'pq_guest';

export function safeCompare(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against dummy buffer to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signToken(payloadObj, secret) {
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeCompare(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function isHttpsRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.split(',')[0].trim() === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  if (cfVisitor.includes('"https"')) return true;
  return false;
}

export function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (cfIp) return String(cfIp).trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

export function serializeCookie(
  name,
  value,
  { maxAge = 60 * 60 * 24 * 30, httpOnly = true, secure = false, path = '/' } = {}
) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'SameSite=Lax'];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_FAILURES = 8;
const failureBuckets = new Map();

export function resetRateLimits() {
  failureBuckets.clear();
}

export function checkAuthRateLimit(req, scope) {
  const key = `${scope}:${getClientIp(req)}`;
  const now = Date.now();
  const entry = failureBuckets.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };

  const recent = entry.filter((ts) => now - ts < AUTH_WINDOW_MS);
  if (recent.length === 0) {
    failureBuckets.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }
  failureBuckets.set(key, recent);

  if (recent.length >= AUTH_MAX_FAILURES) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((AUTH_WINDOW_MS - (now - oldest)) / 1000));
    return { blocked: true, retryAfterSec };
  }
  return { blocked: false, retryAfterSec: 0 };
}

export function recordAuthFailure(req, scope) {
  const key = `${scope}:${getClientIp(req)}`;
  const now = Date.now();
  const recent = (failureBuckets.get(key) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
  recent.push(now);
  failureBuckets.set(key, recent);
  // Prevent unbounded growth under heavy bot scans
  if (failureBuckets.size > 2000) {
    for (const [k, list] of failureBuckets) {
      if (list.every((ts) => now - ts >= AUTH_WINDOW_MS)) failureBuckets.delete(k);
    }
  }
}

export function clearAuthFailures(req, scope) {
  failureBuckets.delete(`${scope}:${getClientIp(req)}`);
}

export function getAuthState(req, store) {
  const settings = store.getSettings();
  const secret = store.getSessionSecret();
  const cookies = parseCookies(req.headers.cookie || '');

  const adminSession = verifyToken(cookies[ADMIN_COOKIE], secret);
  const isAdmin = Boolean(adminSession?.role === 'admin' && adminSession?.pinHash === hashShort(settings.adminPin, secret));

  const guestRequired = Boolean(settings.guestPasscode);
  let isGuestAuthorized = !guestRequired || isAdmin;
  if (guestRequired && !isGuestAuthorized) {
    const guestSession = verifyToken(cookies[GUEST_COOKIE], secret);
    isGuestAuthorized = Boolean(
      guestSession?.role === 'guest' &&
        guestSession?.codeHash === hashShort(settings.guestPasscode, secret)
    );
  }

  return {
    isAdmin,
    guestRequired,
    isGuestAuthorized,
  };
}

export function hashShort(value, secret) {
  return crypto.createHmac('sha256', secret).update(String(value || '')).digest('base64url').slice(0, 16);
}

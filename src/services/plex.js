const CACHE_TTL_MS = 5 * 60 * 1000;

let cache = {
  key: '',
  fetchedAt: 0,
  data: null,
};

function plexHeaders(token) {
  return {
    'X-Plex-Token': token,
    Accept: 'application/json',
  };
}

function parseGuids(guids = [], legacyGuid = '') {
  const out = { tmdbId: '', tvdbId: '', imdbId: '' };
  if (Array.isArray(guids)) {
    for (const g of guids) {
      const id = String(g?.id || '');
      if (id.startsWith('tmdb://')) out.tmdbId = id.slice(7);
      else if (id.startsWith('tvdb://')) out.tvdbId = id.slice(7);
      else if (id.startsWith('imdb://')) out.imdbId = id.slice(7);
    }
  }
  if (legacyGuid) {
    const str = String(legacyGuid);
    if (!out.imdbId) {
      const m = str.match(/imdb:\/\/(tt\d+)/i);
      if (m) out.imdbId = m[1];
    }
    if (!out.tmdbId) {
      const m = str.match(/themoviedb:\/\/(\d+)/i);
      if (m) out.tmdbId = m[1];
    }
    if (!out.tvdbId) {
      const m = str.match(/thetvdb:\/\/(\d+)/i);
      if (m) out.tvdbId = m[1];
    }
  }
  return out;
}

export function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function invalidatePlexCache() {
  cache = { key: '', fetchedAt: 0, data: null };
}

export async function testPlexConnection(url, token) {
  if (!url || !token) {
    throw new Error('Plex URL and Token are required');
  }
  const cleanUrl = url.replace(/\/+$/, '');
  const [rootRes, secRes] = await Promise.all([
    fetch(`${cleanUrl}/`, { headers: plexHeaders(token), signal: AbortSignal.timeout(8000) }),
    fetch(`${cleanUrl}/library/sections`, { headers: plexHeaders(token), signal: AbortSignal.timeout(8000) }),
  ]);

  if (!rootRes.ok) {
    throw new Error(`Plex responded with HTTP ${rootRes.status}`);
  }
  const rootJson = await rootRes.json();
  const secJson = secRes.ok ? await secRes.json() : { MediaContainer: { Directory: [] } };
  const dirs = (secJson.MediaContainer?.Directory || []).filter(
    (d) => d.type === 'movie' || d.type === 'show'
  );

  return {
    serverName: rootJson.MediaContainer?.friendlyName || 'Plex Media Server',
    version: rootJson.MediaContainer?.version || '',
    sections: dirs.map((d) => ({
      id: String(d.key),
      title: d.title,
      type: d.type === 'show' ? 'tv' : 'movie',
    })),
  };
}

export async function getPlexLibrary(settings, { forceRefresh = false } = {}) {
  const { plexUrl, plexToken } = settings;
  if (!plexUrl || !plexToken) {
    return { configured: false, sections: [], items: [], updatedAt: null };
  }

  const cacheKey = `${plexUrl}|${plexToken}`;
  const isFresh =
    !forceRefresh &&
    cache.key === cacheKey &&
    cache.data &&
    Date.now() - cache.fetchedAt < CACHE_TTL_MS;

  if (isFresh) {
    return cache.data;
  }

  const secRes = await fetch(`${plexUrl}/library/sections`, {
    headers: plexHeaders(plexToken),
    signal: AbortSignal.timeout(10000),
  });
  if (!secRes.ok) {
    throw new Error(`Plex sections error (HTTP ${secRes.status})`);
  }
  const secJson = await secRes.json();
  const dirs = (secJson.MediaContainer?.Directory || []).filter(
    (d) => d.type === 'movie' || d.type === 'show'
  );

  const sections = dirs.map((d) => ({
    id: String(d.key),
    title: d.title,
    type: d.type === 'show' ? 'tv' : 'movie',
  }));

  const sectionResults = await Promise.all(
    dirs.map(async (dir) => {
      const mediaType = dir.type === 'show' ? 'tv' : 'movie';
      const [res, seasonsRes] = await Promise.all([
        fetch(
          `${plexUrl}/library/sections/${encodeURIComponent(dir.key)}/all?includeGuids=1`,
          {
            headers: plexHeaders(plexToken),
            signal: AbortSignal.timeout(20000),
          }
        ),
        mediaType === 'tv'
          ? fetch(
              `${plexUrl}/library/sections/${encodeURIComponent(dir.key)}/all?type=3`,
              {
                headers: plexHeaders(plexToken),
                signal: AbortSignal.timeout(20000),
              }
            ).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (!res.ok) return [];
      const json = await res.json();
      const metadata = json.MediaContainer?.Metadata || [];

      // Map parentRatingKey -> sorted list of available season numbers (> 0)
      const seasonsByShow = new Map();
      if (seasonsRes && seasonsRes.ok) {
        const seasonsJson = await seasonsRes.json().catch(() => null);
        const seasonMeta = seasonsJson?.MediaContainer?.Metadata || [];
        for (const s of seasonMeta) {
          const parentKey = String(s.parentRatingKey || '');
          const seasonNum = Number(s.index);
          const hasEpisodes = s.leafCount === undefined || Number(s.leafCount) > 0;
          if (parentKey && Number.isInteger(seasonNum) && seasonNum > 0 && hasEpisodes) {
            if (!seasonsByShow.has(parentKey)) seasonsByShow.set(parentKey, new Set());
            seasonsByShow.get(parentKey).add(seasonNum);
          }
        }
      }

      return metadata.map((m) => {
        const ratingKey = String(m.ratingKey || '');
        const guids = parseGuids(m.Guid, m.guid);
        const genres = Array.isArray(m.Genre) ? m.Genre.map((g) => g.tag).filter(Boolean) : [];
        const directors = Array.isArray(m.Director) ? m.Director.slice(0, 3).map((d) => d.tag).filter(Boolean) : [];
        const cast = Array.isArray(m.Role) ? m.Role.slice(0, 6).map((r) => r.tag).filter(Boolean) : [];
        const availableSeasons =
          mediaType === 'tv' && seasonsByShow.has(ratingKey)
            ? Array.from(seasonsByShow.get(ratingKey)).sort((a, b) => a - b)
            : [];
        return {
          ratingKey,
          sectionId: String(dir.key),
          sectionTitle: dir.title,
          mediaType,
          title: m.title || 'Untitled',
          year: m.year ? Number(m.year) : null,
          tagline: m.tagline || '',
          summary: m.summary || '',
          studio: m.studio || '',
          runtime: m.duration ? Math.round(Number(m.duration) / 60000) : null,
          posterUrl: m.thumb ? `/api/plex/thumb?path=${encodeURIComponent(m.thumb)}` : '',
          rating: m.audienceRating || m.rating || null,
          contentRating: m.contentRating || '',
          genres,
          directors,
          cast,
          addedAt: m.addedAt ? Number(m.addedAt) * 1000 : 0,
          seasonCount: availableSeasons.length || (m.childCount ? Number(m.childCount) : null),
          availableSeasons,
          episodeCount: m.leafCount ? Number(m.leafCount) : null,
          tmdbId: guids.tmdbId,
          tvdbId: guids.tvdbId,
          imdbId: guids.imdbId,
        };
      });
    })
  );

  const items = sectionResults.flat().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

  const data = {
    configured: true,
    sections,
    items,
    updatedAt: new Date().toISOString(),
  };

  cache = {
    key: cacheKey,
    fetchedAt: Date.now(),
    data,
  };

  return data;
}

export function buildPlexIndex(items) {
  const byTmdb = new Map();
  const byTvdb = new Map();
  const byImdb = new Map();
  const byTitleYear = new Map();

  for (const item of items) {
    if (item.tmdbId) byTmdb.set(`${item.mediaType}:${item.tmdbId}`, item);
    if (item.tvdbId) byTvdb.set(`${item.mediaType}:${item.tvdbId}`, item);
    if (item.imdbId) byImdb.set(`${item.mediaType}:${item.imdbId}`, item);
    const key = `${item.mediaType}:${normalizeTitle(item.title)}:${item.year || ''}`;
    byTitleYear.set(key, item);
  }

  return {
    match({ mediaType, externalId, imdbId, title, year }) {
      if (mediaType === 'movie' && externalId && byTmdb.has(`movie:${externalId}`)) {
        return byTmdb.get(`movie:${externalId}`);
      }
      if (mediaType === 'tv' && externalId && byTvdb.has(`tv:${externalId}`)) {
        return byTvdb.get(`tv:${externalId}`);
      }
      if (imdbId && byImdb.has(`${mediaType}:${imdbId}`)) {
        return byImdb.get(`${mediaType}:${imdbId}`);
      }
      if (title) {
        const exact = byTitleYear.get(`${mediaType}:${normalizeTitle(title)}:${year || ''}`);
        if (exact) return exact;
      }
      return null;
    },
  };
}

export async function fetchPlexThumb(settings, thumbPath) {
  const { plexUrl, plexToken } = settings;
  if (!plexUrl || !plexToken) {
    return { status: 404 };
  }
  const clean = String(thumbPath || '');
  // Strict allowlist to prevent SSRF via arbitrary paths
  if (
    !(clean.startsWith('/library/') || clean.startsWith('/photo/')) ||
    clean.includes('..') ||
    clean.includes('://') ||
    clean.includes('@')
  ) {
    return { status: 400 };
  }

  const target = `${plexUrl}/photo/:/transcode?width=340&height=510&minSize=1&upscale=1&url=${encodeURIComponent(clean)}`;
  const res = await fetch(target, {
    headers: { 'X-Plex-Token': plexToken },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    // Fallback to raw thumb path
    const rawRes = await fetch(`${plexUrl}${clean}`, {
      headers: { 'X-Plex-Token': plexToken },
      signal: AbortSignal.timeout(10000),
    });
    if (!rawRes.ok) return { status: rawRes.status };
    const buf = Buffer.from(await rawRes.arrayBuffer());
    return {
      status: 200,
      contentType: rawRes.headers.get('content-type') || 'image/jpeg',
      body: buf,
    };
  }

  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: 200,
    contentType: res.headers.get('content-type') || 'image/jpeg',
    body: buf,
  };
}

const CACHE_TTL_MS = 2 * 60 * 1000;

let libCache = {
  key: '',
  fetchedAt: 0,
  items: [],
};

function radarrHeaders(apiKey) {
  return {
    'X-Api-Key': apiKey,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function extractPoster(movie) {
  if (movie.remotePoster) return movie.remotePoster;
  if (Array.isArray(movie.images)) {
    const poster = movie.images.find((img) => img.coverType === 'poster');
    if (poster?.remoteUrl) return poster.remoteUrl;
  }
  return '';
}

export function invalidateRadarrCache() {
  libCache = { key: '', fetchedAt: 0, items: [] };
}

export async function testRadarrConnection(url, apiKey) {
  if (!url || !apiKey) throw new Error('Radarr URL and API Key are required');
  const cleanUrl = url.replace(/\/+$/, '');

  const [statusRes, profilesRes, foldersRes] = await Promise.all([
    fetch(`${cleanUrl}/api/v3/system/status`, {
      headers: radarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
    fetch(`${cleanUrl}/api/v3/qualityprofile`, {
      headers: radarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
    fetch(`${cleanUrl}/api/v3/rootfolder`, {
      headers: radarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
  ]);

  if (!statusRes.ok) {
    throw new Error(`Radarr responded with HTTP ${statusRes.status}`);
  }
  const status = await statusRes.json();
  const qualityProfiles = profilesRes.ok
    ? (await profilesRes.json()).map((p) => ({ id: p.id, name: p.name }))
    : [];
  const rootFolders = foldersRes.ok
    ? (await foldersRes.json()).map((f) => ({
        id: f.id,
        path: f.path,
        freeSpace: f.freeSpace || 0,
      }))
    : [];

  return {
    version: status.version || '',
    appName: status.appName || 'Radarr',
    qualityProfiles,
    rootFolders,
  };
}

export async function getRadarrOptions(settings) {
  if (!settings.radarrUrl || !settings.radarrApiKey) {
    return { configured: false, qualityProfiles: [], rootFolders: [] };
  }
  const info = await testRadarrConnection(settings.radarrUrl, settings.radarrApiKey);
  return {
    configured: true,
    qualityProfiles: info.qualityProfiles,
    rootFolders: info.rootFolders,
  };
}

export async function getRadarrLibrary(settings, { forceRefresh = false } = {}) {
  const { radarrUrl, radarrApiKey } = settings;
  if (!radarrUrl || !radarrApiKey) return [];

  const cacheKey = `${radarrUrl}|${radarrApiKey}`;
  if (!forceRefresh && libCache.key === cacheKey && Date.now() - libCache.fetchedAt < CACHE_TTL_MS) {
    return libCache.items;
  }

  const res = await fetch(`${radarrUrl}/api/v3/movie`, {
    headers: radarrHeaders(radarrApiKey),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Radarr library error (HTTP ${res.status})`);
  }
  const movies = await res.json();
  const items = movies.map((m) => ({
    arrId: m.id,
    mediaType: 'movie',
    externalId: String(m.tmdbId),
    imdbId: m.imdbId || '',
    title: m.title,
    year: m.year || null,
    overview: m.overview || '',
    posterUrl: extractPoster(m),
    hasFile: Boolean(m.hasFile),
    monitored: Boolean(m.monitored),
    status: m.status || '',
    addedAt: m.added ? Date.parse(m.added) : 0,
    genres: Array.isArray(m.genres) ? m.genres : [],
  }));

  libCache = { key: cacheKey, fetchedAt: Date.now(), items };
  return items;
}

export async function searchRadarr(settings, term) {
  const { radarrUrl, radarrApiKey } = settings;
  if (!radarrUrl || !radarrApiKey) return [];

  const res = await fetch(
    `${radarrUrl}/api/v3/movie/lookup?term=${encodeURIComponent(term)}`,
    {
      headers: radarrHeaders(radarrApiKey),
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!res.ok) {
    throw new Error(`Radarr search error (HTTP ${res.status})`);
  }
  const results = await res.json();
  return (Array.isArray(results) ? results : []).slice(0, 20).map((m) => ({
    mediaType: 'movie',
    externalId: String(m.tmdbId),
    imdbId: m.imdbId || '',
    title: m.title || 'Untitled',
    year: m.year || null,
    overview: m.overview || '',
    posterUrl: extractPoster(m),
    runtime: m.runtime || null,
    rating: m.ratings?.tmdb?.value || m.ratings?.imdb?.value || null,
    genres: Array.isArray(m.genres) ? m.genres.slice(0, 3) : [],
    inArr: Boolean(m.id),
    arrId: m.id || null,
    arrHasFile: Boolean(m.hasFile),
    arrMonitored: Boolean(m.monitored),
  }));
}

export async function addMovieToRadarr(settings, { tmdbId, qualityProfileId, rootFolderPath }) {
  const { radarrUrl, radarrApiKey } = settings;
  if (!radarrUrl || !radarrApiKey) {
    throw new Error('Radarr is not configured yet. Configure it in Admin → Settings.');
  }

  // Check if movie is already in Radarr
  const existingLib = await getRadarrLibrary(settings, { forceRefresh: true });
  const existing = existingLib.find((m) => String(m.externalId) === String(tmdbId));
  if (existing) {
    return {
      arrId: existing.arrId,
      alreadyExists: true,
      hasFile: existing.hasFile,
    };
  }

  // Resolve defaults if not passed explicitly
  let qId = qualityProfileId || settings.radarrQualityProfileId;
  let folder = rootFolderPath || settings.radarrRootFolder;

  if (!qId || !folder) {
    const info = await testRadarrConnection(radarrUrl, radarrApiKey);
    if (!qId) qId = info.qualityProfiles[0]?.id;
    if (!folder) folder = info.rootFolders[0]?.path;
  }

  if (!qId || !folder) {
    throw new Error('Could not determine Radarr Quality Profile or Root Folder. Set defaults in Settings.');
  }

  // Lookup full movie object from Radarr
  const lookupRes = await fetch(
    `${radarrUrl}/api/v3/movie/lookup/tmdb?tmdbId=${encodeURIComponent(tmdbId)}`,
    {
      headers: radarrHeaders(radarrApiKey),
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!lookupRes.ok) {
    throw new Error(`Radarr lookup failed for TMDB #${tmdbId} (HTTP ${lookupRes.status})`);
  }
  const movie = await lookupRes.json();

  const payload = {
    ...movie,
    qualityProfileId: Number(qId),
    rootFolderPath: folder,
    monitored: true,
    minimumAvailability: 'announced',
    addOptions: {
      searchForMovie: true,
    },
  };

  const addRes = await fetch(`${radarrUrl}/api/v3/movie`, {
    method: 'POST',
    headers: radarrHeaders(radarrApiKey),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  if (!addRes.ok) {
    const errText = await addRes.text();
    let message = `Radarr add failed (HTTP ${addRes.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (Array.isArray(parsed) && parsed[0]?.errorMessage) {
        message = parsed.map((e) => e.errorMessage).join('; ');
      } else if (parsed?.message) {
        message = parsed.message;
      }
    } catch {
      if (errText) message = `${message}: ${errText.slice(0, 200)}`;
    }
    throw new Error(message);
  }

  const created = await addRes.json();
  invalidateRadarrCache();

  return {
    arrId: created.id,
    alreadyExists: false,
    hasFile: Boolean(created.hasFile),
  };
}

export async function getRadarrQueue(settings) {
  const { radarrUrl, radarrApiKey } = settings;
  if (!radarrUrl || !radarrApiKey) return [];

  const res = await fetch(
    `${radarrUrl}/api/v3/queue?page=1&pageSize=50&includeMovie=true`,
    {
      headers: radarrHeaders(radarrApiKey),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    throw new Error(`Radarr queue error (HTTP ${res.status})`);
  }
  const json = await res.json();
  const records = Array.isArray(json.records) ? json.records : Array.isArray(json) ? json : [];

  return records.map((rec) => {
    const movie = rec.movie || {};
    const size = Number(rec.size || 0);
    const sizeleft = Number(rec.sizeleft || 0);
    const progress =
      size > 0 ? Math.min(100, Math.max(0, Math.round(((size - sizeleft) / size) * 100))) : 0;
    const statusMessages = Array.isArray(rec.statusMessages)
      ? rec.statusMessages.flatMap((m) => m.messages || (m.title ? [m.title] : [])).filter(Boolean)
      : [];

    return {
      id: `radarr-${rec.id}`,
      source: 'Radarr',
      mediaType: 'movie',
      title: movie.title || rec.title || 'Unknown Movie',
      year: movie.year || null,
      subtitle: '',
      posterUrl: extractPoster(movie),
      quality: rec.quality?.quality?.name || '',
      status: String(rec.status || 'downloading').toLowerCase(),
      trackedState: String(rec.trackedDownloadState || '').toLowerCase(),
      trackedStatus: String(rec.trackedDownloadStatus || '').toLowerCase(),
      size,
      sizeleft,
      progress,
      timeleft: rec.timeleft || '',
      estimatedCompletionTime: rec.estimatedCompletionTime || null,
      warning: statusMessages[0] || rec.errorMessage || '',
    };
  });
}

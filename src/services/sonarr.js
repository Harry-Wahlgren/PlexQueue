const CACHE_TTL_MS = 2 * 60 * 1000;

let libCache = {
  key: '',
  fetchedAt: 0,
  items: [],
};

function sonarrHeaders(apiKey) {
  return {
    'X-Api-Key': apiKey,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function extractPoster(series) {
  if (series.remotePoster) return series.remotePoster;
  if (Array.isArray(series.images)) {
    const poster = series.images.find((img) => img.coverType === 'poster');
    if (poster?.remoteUrl) return poster.remoteUrl;
  }
  return '';
}

export function invalidateSonarrCache() {
  libCache = { key: '', fetchedAt: 0, items: [] };
}

export async function testSonarrConnection(url, apiKey) {
  if (!url || !apiKey) throw new Error('Sonarr URL and API Key are required');
  const cleanUrl = url.replace(/\/+$/, '');

  const [statusRes, profilesRes, foldersRes] = await Promise.all([
    fetch(`${cleanUrl}/api/v3/system/status`, {
      headers: sonarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
    fetch(`${cleanUrl}/api/v3/qualityprofile`, {
      headers: sonarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
    fetch(`${cleanUrl}/api/v3/rootfolder`, {
      headers: sonarrHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    }),
  ]);

  if (!statusRes.ok) {
    throw new Error(`Sonarr responded with HTTP ${statusRes.status}`);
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
    appName: status.appName || 'Sonarr',
    qualityProfiles,
    rootFolders,
  };
}

export async function getSonarrOptions(settings) {
  if (!settings.sonarrUrl || !settings.sonarrApiKey) {
    return { configured: false, qualityProfiles: [], rootFolders: [] };
  }
  const info = await testSonarrConnection(settings.sonarrUrl, settings.sonarrApiKey);
  return {
    configured: true,
    qualityProfiles: info.qualityProfiles,
    rootFolders: info.rootFolders,
  };
}

function mapSeasonDetails(seasons) {
  if (!Array.isArray(seasons)) return [];
  return seasons
    .filter((x) => Number(x.seasonNumber) > 0)
    .map((x) => {
      const st = x.statistics || {};
      const episodeFileCount = Number(st.episodeFileCount || 0);
      const totalEpisodeCount = Number(st.totalEpisodeCount || st.episodeCount || 0);
      return {
        seasonNumber: Number(x.seasonNumber),
        monitored: Boolean(x.monitored),
        episodeFileCount,
        totalEpisodeCount,
        hasFile: episodeFileCount > 0,
      };
    })
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export async function getSonarrLibrary(settings, { forceRefresh = false } = {}) {
  const { sonarrUrl, sonarrApiKey } = settings;
  if (!sonarrUrl || !sonarrApiKey) return [];

  const cacheKey = `${sonarrUrl}|${sonarrApiKey}`;
  if (!forceRefresh && libCache.key === cacheKey && Date.now() - libCache.fetchedAt < CACHE_TTL_MS) {
    return libCache.items;
  }

  const res = await fetch(`${sonarrUrl}/api/v3/series`, {
    headers: sonarrHeaders(sonarrApiKey),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Sonarr library error (HTTP ${res.status})`);
  }
  const seriesList = await res.json();
  const items = seriesList.map((s) => {
    const stats = s.statistics || {};
    const epFiles = stats.episodeFileCount || 0;
    const epTotal = stats.totalEpisodeCount || stats.episodeCount || 0;
    const seasonDetails = mapSeasonDetails(s.seasons);
    const availableSeasons = seasonDetails
      .filter((sd) => sd.hasFile)
      .map((sd) => sd.seasonNumber);
    return {
      arrId: s.id,
      mediaType: 'tv',
      externalId: String(s.tvdbId),
      imdbId: s.imdbId || '',
      title: s.title,
      year: s.year || null,
      overview: s.overview || '',
      posterUrl: extractPoster(s),
      hasFile: epFiles > 0,
      episodeFileCount: epFiles,
      episodeCount: epTotal,
      seasonCount: stats.seasonCount || seasonDetails.length,
      availableSeasons,
      seasonDetails,
      monitored: Boolean(s.monitored),
      status: s.status || '',
      addedAt: s.added ? Date.parse(s.added) : 0,
      genres: Array.isArray(s.genres) ? s.genres : [],
    };
  });

  libCache = { key: cacheKey, fetchedAt: Date.now(), items };
  return items;
}

function classifySeriesRelease(s) {
  const status = String(s.status || '').toLowerCase();
  const firstAired = s.firstAired ? String(s.firstAired).slice(0, 10) : '';
  const airedMs = firstAired ? Date.parse(firstAired) : null;
  const isFuture = airedMs !== null && Number.isFinite(airedMs) && airedMs > Date.now();
  const releaseStatus = status === 'upcoming' || isFuture ? 'upcoming' : 'released';
  return {
    releaseStatus,
    releaseDate: firstAired,
    digitalRelease: '',
  };
}

export async function searchSonarr(settings, term) {
  const { sonarrUrl, sonarrApiKey } = settings;
  if (!sonarrUrl || !sonarrApiKey) return [];

  const res = await fetch(
    `${sonarrUrl}/api/v3/series/lookup?term=${encodeURIComponent(term)}`,
    {
      headers: sonarrHeaders(sonarrApiKey),
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!res.ok) {
    throw new Error(`Sonarr search error (HTTP ${res.status})`);
  }
  const results = await res.json();
  return (Array.isArray(results) ? results : []).slice(0, 20).map((s) => {
    const seasonDetails = mapSeasonDetails(s.seasons);
    const seasons = seasonDetails.map((sd) => sd.seasonNumber);
    const stats = s.statistics || {};
    return {
      mediaType: 'tv',
      externalId: String(s.tvdbId),
      imdbId: s.imdbId || '',
      title: s.title || 'Untitled',
      year: s.year || null,
      overview: s.overview || '',
      posterUrl: extractPoster(s),
      network: s.network || '',
      rating: s.ratings?.value || null,
      genres: Array.isArray(s.genres) ? s.genres.slice(0, 3) : [],
      ...classifySeriesRelease(s),
      seasons,
      seasonDetails,
      seasonCount: seasons.length,
      inArr: Boolean(s.id),
      arrId: s.id || null,
      arrHasFile: (stats.episodeFileCount || 0) > 0,
      arrMonitored: Boolean(s.monitored),
    };
  });
}

async function parseArrError(res, fallback) {
  const errText = await res.text();
  let message = fallback;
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
  return message;
}

export async function addSeriesToSonarr(
  settings,
  { tvdbId, qualityProfileId, rootFolderPath, seasons = 'all' }
) {
  const { sonarrUrl, sonarrApiKey } = settings;
  if (!sonarrUrl || !sonarrApiKey) {
    throw new Error('Sonarr is not configured yet. Configure it in Admin → Settings.');
  }

  const selectedSet = Array.isArray(seasons) && seasons.length > 0
    ? new Set(seasons.map(Number).filter((n) => Number.isInteger(n) && n > 0))
    : null;

  const existingLib = await getSonarrLibrary(settings, { forceRefresh: true });
  const existing = existingLib.find((s) => String(s.externalId) === String(tvdbId));

  // If the show ALREADY exists in Sonarr, enable monitoring on the requested season(s) and trigger a search!
  if (existing) {
    const getRes = await fetch(`${sonarrUrl}/api/v3/series/${existing.arrId}`, {
      headers: sonarrHeaders(sonarrApiKey),
      signal: AbortSignal.timeout(12000),
    });
    if (!getRes.ok) {
      throw new Error(`Sonarr fetch existing series failed (HTTP ${getRes.status})`);
    }
    const fullSeries = await getRes.json();

    const targetSeasonNums = selectedSet
      ? Array.from(selectedSet).sort((a, b) => a - b)
      : (fullSeries.seasons || [])
          .filter((s) => Number(s.seasonNumber) > 0)
          .map((s) => Number(s.seasonNumber))
          .sort((a, b) => a - b);

    const updatedSeasonsList = (fullSeries.seasons || []).map((s) => {
      const num = Number(s.seasonNumber);
      if (num === 0) return s;
      if (!selectedSet || selectedSet.has(num)) {
        return { ...s, monitored: true };
      }
      return s;
    });

    const putPayload = {
      ...fullSeries,
      monitored: true,
      seasons: updatedSeasonsList,
    };

    const putRes = await fetch(`${sonarrUrl}/api/v3/series/${existing.arrId}`, {
      method: 'PUT',
      headers: sonarrHeaders(sonarrApiKey),
      body: JSON.stringify(putPayload),
      signal: AbortSignal.timeout(15000),
    });
    if (!putRes.ok) {
      throw new Error(await parseArrError(putRes, `Sonarr update failed (HTTP ${putRes.status})`));
    }

    // Trigger immediate search for the requested season(s)
    if (selectedSet && targetSeasonNums.length > 0) {
      await Promise.all(
        targetSeasonNums.map((seasonNumber) =>
          fetch(`${sonarrUrl}/api/v3/command`, {
            method: 'POST',
            headers: sonarrHeaders(sonarrApiKey),
            body: JSON.stringify({
              name: 'SeasonSearch',
              seriesId: existing.arrId,
              seasonNumber,
            }),
            signal: AbortSignal.timeout(12000),
          }).catch(() => null)
        )
      );
    } else {
      await fetch(`${sonarrUrl}/api/v3/command`, {
        method: 'POST',
        headers: sonarrHeaders(sonarrApiKey),
        body: JSON.stringify({
          name: 'SeriesSearch',
          seriesId: existing.arrId,
        }),
        signal: AbortSignal.timeout(12000),
      }).catch(() => null);
    }

    invalidateSonarrCache();

    // Check if ALL requested seasons already have episode files
    const targetDetails = existing.seasonDetails.filter((sd) =>
      targetSeasonNums.includes(sd.seasonNumber)
    );
    const allRequestedHaveFiles =
      targetDetails.length > 0 && targetDetails.every((sd) => sd.hasFile);

    return {
      arrId: existing.arrId,
      alreadyExists: true,
      updatedSeasons: targetSeasonNums,
      hasFile: allRequestedHaveFiles,
    };
  }

  let qId = qualityProfileId || settings.sonarrQualityProfileId;
  let folder = rootFolderPath || settings.sonarrRootFolder;

  if (!qId || !folder) {
    const info = await testSonarrConnection(sonarrUrl, sonarrApiKey);
    if (!qId) qId = info.qualityProfiles[0]?.id;
    if (!folder) folder = info.rootFolders[0]?.path;
  }

  if (!qId || !folder) {
    throw new Error('Could not determine Sonarr Quality Profile or Root Folder. Set defaults in Settings.');
  }

  // Lookup full series object via tvdb: query
  const lookupRes = await fetch(
    `${sonarrUrl}/api/v3/series/lookup?term=${encodeURIComponent(`tvdb:${tvdbId}`)}`,
    {
      headers: sonarrHeaders(sonarrApiKey),
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!lookupRes.ok) {
    throw new Error(`Sonarr lookup failed for TVDB #${tvdbId} (HTTP ${lookupRes.status})`);
  }
  const lookupList = await lookupRes.json();
  const series = Array.isArray(lookupList)
    ? lookupList.find((s) => String(s.tvdbId) === String(tvdbId)) || lookupList[0]
    : lookupList;

  if (!series) {
    throw new Error(`Series TVDB #${tvdbId} not found in Sonarr lookup`);
  }

  const mappedSeasons = Array.isArray(series.seasons)
    ? series.seasons.map((s) => ({
        ...s,
        monitored:
          s.seasonNumber === 0
            ? false
            : selectedSet
              ? selectedSet.has(Number(s.seasonNumber))
              : true,
      }))
    : [];

  const addOptions = {
    searchForMissingEpisodes: true,
    searchForCutoffUnmetEpisodes: false,
  };
  if (!selectedSet) {
    addOptions.monitor = 'all';
  }

  const payload = {
    ...series,
    qualityProfileId: Number(qId),
    rootFolderPath: folder,
    monitored: true,
    seasonFolder: true,
    seasons: mappedSeasons,
    addOptions,
  };

  const addRes = await fetch(`${sonarrUrl}/api/v3/series`, {
    method: 'POST',
    headers: sonarrHeaders(sonarrApiKey),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  if (!addRes.ok) {
    throw new Error(await parseArrError(addRes, `Sonarr add failed (HTTP ${addRes.status})`));
  }

  const created = await addRes.json();
  invalidateSonarrCache();

  return {
    arrId: created.id,
    alreadyExists: false,
    hasFile: (created.statistics?.episodeFileCount || 0) > 0,
  };
}

function pad2(n) {
  return String(Number(n || 0)).padStart(2, '0');
}

export async function getSonarrQueue(settings) {
  const { sonarrUrl, sonarrApiKey } = settings;
  if (!sonarrUrl || !sonarrApiKey) return [];

  const res = await fetch(
    `${sonarrUrl}/api/v3/queue?page=1&pageSize=100&includeSeries=true&includeEpisode=true`,
    {
      headers: sonarrHeaders(sonarrApiKey),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    throw new Error(`Sonarr queue error (HTTP ${res.status})`);
  }
  const json = await res.json();
  const records = Array.isArray(json.records) ? json.records : Array.isArray(json) ? json : [];

  // Collapse multi-episode season packs that share the same downloadId & seriesId into one clean item
  const grouped = new Map();
  for (const rec of records) {
    const series = rec.series || {};
    const ep = rec.episode || {};
    const groupKey = rec.downloadId ? `${rec.seriesId || series.id || 's'}:${rec.downloadId}` : `rec:${rec.id}`;

    if (grouped.has(groupKey)) {
      const entry = grouped.get(groupKey);
      entry._episodes.push(ep);
      continue;
    }

    const size = Number(rec.size || 0);
    const sizeleft = Number(rec.sizeleft || 0);
    const progress =
      size > 0 ? Math.min(100, Math.max(0, Math.round(((size - sizeleft) / size) * 100))) : 0;
    const statusMessages = Array.isArray(rec.statusMessages)
      ? rec.statusMessages.flatMap((m) => m.messages || (m.title ? [m.title] : [])).filter(Boolean)
      : [];

    grouped.set(groupKey, {
      id: `sonarr-${rec.id}`,
      source: 'Sonarr',
      mediaType: 'tv',
      title: series.title || rec.title || 'Unknown Series',
      year: series.year || null,
      posterUrl: extractPoster(series),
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
      _episodes: ep.seasonNumber !== undefined ? [ep] : [],
      _seasonNumber: rec.seasonNumber ?? ep.seasonNumber ?? null,
    });
  }

  return Array.from(grouped.values()).map((entry) => {
    const eps = entry._episodes;
    let subtitle = '';
    if (eps.length === 1) {
      const e = eps[0];
      const code = `S${pad2(e.seasonNumber)}E${pad2(e.episodeNumber)}`;
      subtitle = e.title ? `${code} · ${e.title}` : code;
    } else if (eps.length > 1) {
      const seasons = Array.from(new Set(eps.map((e) => e.seasonNumber))).sort((a, b) => a - b);
      const sText = seasons.length === 1 ? `Season ${seasons[0]}` : `Seasons ${seasons.join(', ')}`;
      subtitle = `${sText} (${eps.length} episodes)`;
    } else if (entry._seasonNumber !== null) {
      subtitle = `Season ${entry._seasonNumber}`;
    }

    const { _episodes, _seasonNumber, ...clean } = entry;
    return { ...clean, subtitle };
  });
}

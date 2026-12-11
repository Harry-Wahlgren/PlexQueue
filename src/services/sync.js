import { getPlexLibrary, buildPlexIndex, invalidatePlexCache } from './plex.js';
import {
  getRadarrLibrary,
  getRadarrQueue,
  lookupRadarrMovieByTmdb,
  searchRadarr,
  invalidateRadarrCache,
} from './radarr.js';
import { getSonarrLibrary, getSonarrQueue, searchSonarr, invalidateSonarrCache } from './sonarr.js';
import { searchDemo, getDemoPlexLibrary, getDemoDownloads } from './demo.js';

export function invalidateAllCaches() {
  invalidatePlexCache();
  invalidateRadarrCache();
  invalidateSonarrCache();
}

function requestCoversSeason(req, seasonNumber) {
  if (!req) return false;
  if (req.seasons === 'all') return true;
  if (Array.isArray(req.seasons)) {
    return req.seasons.map(Number).includes(Number(seasonNumber));
  }
  return false;
}

export async function getLibraryView(store, { forceRefresh = false } = {}) {
  const settings = store.getSettings();

  if (settings.plexUrl && settings.plexToken) {
    const plex = await getPlexLibrary(settings, { forceRefresh });
    return {
      source: 'plex',
      ...plex,
    };
  }

  if (settings.demoMode) {
    return {
      source: 'demo',
      ...getDemoPlexLibrary(),
    };
  }

  // Fallback to Radarr + Sonarr downloaded libraries if Plex isn't configured yet
  const [movies, shows] = await Promise.all([
    settings.radarrUrl && settings.radarrApiKey
      ? getRadarrLibrary(settings, { forceRefresh }).catch(() => [])
      : [],
    settings.sonarrUrl && settings.sonarrApiKey
      ? getSonarrLibrary(settings, { forceRefresh }).catch(() => [])
      : [],
  ]);

  const items = [];
  const sections = [];

  const downloadedMovies = movies.filter((m) => m.hasFile);
  if (downloadedMovies.length > 0) {
    sections.push({ id: 'radarr', title: 'Movies (Radarr)', type: 'movie' });
    for (const m of downloadedMovies) {
      items.push({
        ratingKey: `radarr-${m.arrId}`,
        sectionId: 'radarr',
        sectionTitle: 'Movies (Radarr)',
        mediaType: 'movie',
        title: m.title,
        year: m.year,
        summary: m.overview,
        posterUrl: m.posterUrl,
        genres: m.genres,
        addedAt: m.addedAt,
        tmdbId: m.externalId,
        imdbId: m.imdbId,
      });
    }
  }

  const downloadedShows = shows.filter((s) => s.hasFile);
  if (downloadedShows.length > 0) {
    sections.push({ id: 'sonarr', title: 'TV Shows (Sonarr)', type: 'tv' });
    for (const s of downloadedShows) {
      items.push({
        ratingKey: `sonarr-${s.arrId}`,
        sectionId: 'sonarr',
        sectionTitle: 'TV Shows (Sonarr)',
        mediaType: 'tv',
        title: s.title,
        year: s.year,
        summary: s.overview,
        posterUrl: s.posterUrl,
        genres: s.genres,
        addedAt: s.addedAt,
        seasonCount: s.availableSeasons?.length || s.seasonCount,
        availableSeasons: s.availableSeasons || [],
        episodeCount: s.episodeFileCount,
        tvdbId: s.externalId,
        imdbId: s.imdbId,
      });
    }
  }

  items.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

  return {
    source: items.length > 0 ? 'arr' : 'none',
    configured: items.length > 0,
    sections,
    items,
    updatedAt: new Date().toISOString(),
  };
}

function buildTvAvailability(item, plexMatch, sonarrEntry, reqList) {
  // Gather all known positive season numbers across lookup, Sonarr library, and Plex
  const seasonSet = new Set();
  for (const s of item.seasons || []) {
    if (Number(s) > 0) seasonSet.add(Number(s));
  }
  for (const sd of item.seasonDetails || []) {
    if (Number(sd.seasonNumber) > 0) seasonSet.add(Number(sd.seasonNumber));
  }
  for (const sd of sonarrEntry?.seasonDetails || []) {
    if (Number(sd.seasonNumber) > 0) seasonSet.add(Number(sd.seasonNumber));
  }
  for (const s of plexMatch?.availableSeasons || []) {
    if (Number(s) > 0) seasonSet.add(Number(s));
  }
  for (const s of item.plexAvailableSeasons || []) {
    if (Number(s) > 0) seasonSet.add(Number(s));
  }

  const allSeasons = Array.from(seasonSet).sort((a, b) => a - b);

  // Build per-season lookup maps
  const plexSeasons = new Set(
    plexMatch?.availableSeasons?.length
      ? plexMatch.availableSeasons
      : item.plexAvailableSeasons || []
  );

  // Merge Sonarr season details (library takes precedence because it always includes statistics)
  const sonarrBySeason = new Map();
  for (const sd of item.seasonDetails || []) {
    sonarrBySeason.set(Number(sd.seasonNumber), sd);
  }
  for (const sd of sonarrEntry?.seasonDetails || []) {
    sonarrBySeason.set(Number(sd.seasonNumber), sd);
  }

  const activeReqs = (reqList || []).filter((r) => r.status !== 'denied');
  const pendingReqs = activeReqs.filter((r) => r.status === 'pending');
  const approvedReqs = activeReqs.filter((r) => r.status === 'approved');
  const availableReqs = activeReqs.filter((r) => r.status === 'available');

  // If Plex matched the show, but we have no season list at all, fall back to whole-show Plex status
  if (allSeasons.length === 0) {
    if (plexMatch || item.onPlex) {
      return {
        seasonStatuses: [],
        missingSeasons: [],
        availability: {
          state: 'on_plex',
          label: 'On Plex',
          plexSection: plexMatch?.sectionTitle || item.plexSection || 'Plex',
        },
      };
    }
    if (sonarrEntry?.hasFile || item.arrHasFile) {
      return {
        seasonStatuses: [],
        missingSeasons: [],
        availability: { state: 'available', label: 'Available' },
      };
    }
    if (sonarrEntry || item.inArr || approvedReqs.length > 0) {
      return {
        seasonStatuses: [],
        missingSeasons: [],
        availability: { state: 'downloading', label: 'Downloading' },
      };
    }
    if (pendingReqs.length > 0) {
      const top = pendingReqs[0];
      return {
        seasonStatuses: [],
        missingSeasons: [],
        availability: {
          state: 'requested',
          label: 'Requested',
          requestId: top.id,
          votes: top.votes,
          requestedBy: top.requestedBy,
        },
      };
    }
    return {
      seasonStatuses: [],
      missingSeasons: [],
      availability: { state: 'none', label: '' },
    };
  }

  // If Plex matched the show AND Plex didn't return season numbers (e.g. type=3 unsupported) AND Sonarr has no per-season data, treat all as on_plex
  const plexMatchedWithoutSeasonList =
    Boolean(plexMatch) &&
    plexSeasons.size === 0 &&
    !sonarrEntry &&
    !(item.plexAvailableSeasons && item.plexAvailableSeasons.length > 0);

  const seasonStatuses = allSeasons.map((num) => {
    const sArr = sonarrBySeason.get(num);
    const pendingReq = pendingReqs.find((r) => requestCoversSeason(r, num));
    const approvedReq = approvedReqs.find((r) => requestCoversSeason(r, num));
    const availableReq = availableReqs.find((r) => requestCoversSeason(r, num));

    if (plexSeasons.has(num) || plexMatchedWithoutSeasonList) {
      return { seasonNumber: num, status: 'on_plex' };
    }
    if (sArr?.hasFile || availableReq) {
      return { seasonNumber: num, status: 'available' };
    }
    if ((sonarrEntry && sArr?.monitored) || (item.inArr && sArr?.monitored) || approvedReq) {
      return { seasonNumber: num, status: 'downloading' };
    }
    if (pendingReq) {
      return {
        seasonNumber: num,
        status: 'requested',
        requestId: pendingReq.id,
        votes: pendingReq.votes,
        requestedBy: pendingReq.requestedBy,
      };
    }
    return { seasonNumber: num, status: 'missing' };
  });

  const availableSeasons = seasonStatuses
    .filter((s) => s.status === 'on_plex' || s.status === 'available')
    .map((s) => s.seasonNumber);
  const downloadingSeasons = seasonStatuses
    .filter((s) => s.status === 'downloading')
    .map((s) => s.seasonNumber);
  const requestedSeasons = seasonStatuses
    .filter((s) => s.status === 'requested')
    .map((s) => s.seasonNumber);
  const missingSeasons = seasonStatuses
    .filter((s) => s.status === 'missing')
    .map((s) => s.seasonNumber);

  const total = allSeasons.length;
  const plexSection = plexMatch?.sectionTitle || item.plexSection || 'Plex';
  let availability;

  if (availableSeasons.length === total) {
    availability = {
      state: plexSeasons.size > 0 || plexMatchedWithoutSeasonList ? 'on_plex' : 'available',
      label: plexSeasons.size > 0 || plexMatchedWithoutSeasonList ? 'On Plex' : 'Available',
      plexSection,
      availableSeasons,
    };
  } else if (missingSeasons.length > 0) {
    // At least one season is missing and can be requested!
    if (availableSeasons.length > 0) {
      availability = {
        state: 'partial',
        label: `${availableSeasons.length}/${total} on Plex`,
        plexSection,
        availableSeasons,
        missingSeasons,
      };
    } else if (downloadingSeasons.length > 0) {
      availability = {
        state: 'partial',
        label: `${downloadingSeasons.length}/${total} Downloading`,
        missingSeasons,
      };
    } else if (requestedSeasons.length > 0) {
      availability = {
        state: 'partial',
        label: `${requestedSeasons.length}/${total} Requested`,
        missingSeasons,
      };
    } else {
      availability = {
        state: 'none',
        label: '',
        missingSeasons,
      };
    }
  } else {
    // No missing seasons remain — everything is either available, downloading, or requested
    if (requestedSeasons.length > 0) {
      const topReq = pendingReqs[0];
      availability = {
        state: 'requested',
        label:
          availableSeasons.length > 0
            ? `${availableSeasons.length}/${total} Plex · Requested`
            : 'Requested',
        requestId: topReq?.id,
        votes: topReq?.votes || 1,
        requestedBy: topReq?.requestedBy || '',
        availableSeasons,
      };
    } else {
      availability = {
        state: 'downloading',
        label:
          availableSeasons.length > 0
            ? `${availableSeasons.length}/${total} · Downloading`
            : 'Downloading',
        availableSeasons,
      };
    }
  }

  return {
    seasons: allSeasons,
    seasonCount: total,
    seasonStatuses,
    missingSeasons,
    availability,
  };
}

export async function unifiedSearch(store, term, type = 'all') {
  const settings = store.getSettings();
  const q = String(term || '').trim();
  const mediaFilter = ['all', 'movie', 'tv'].includes(type) ? type : 'all';

  const hasRadarr = Boolean(settings.radarrUrl && settings.radarrApiKey);
  const hasSonarr = Boolean(settings.sonarrUrl && settings.sonarrApiKey);
  const useDemo = settings.demoMode && !hasRadarr && !hasSonarr;

  const warnings = [];
  let rawResults = [];

  if (useDemo) {
    rawResults = searchDemo(q, mediaFilter);
  } else {
    if (!q) {
      return { results: [], warnings: [], demo: false };
    }
    const tasks = [];

    if ((mediaFilter === 'all' || mediaFilter === 'movie') && hasRadarr) {
      tasks.push(
        searchRadarr(settings, q).catch((err) => {
          warnings.push(`Radarr: ${err.message}`);
          return [];
        })
      );
    }

    if ((mediaFilter === 'all' || mediaFilter === 'tv') && hasSonarr) {
      tasks.push(
        searchSonarr(settings, q).catch((err) => {
          warnings.push(`Sonarr: ${err.message}`);
          return [];
        })
      );
    }

    const groups = await Promise.all(tasks);
    if (groups.length === 2) {
      const [a, b] = groups;
      const max = Math.max(a.length, b.length);
      for (let i = 0; i < max; i++) {
        if (a[i]) rawResults.push(a[i]);
        if (b[i]) rawResults.push(b[i]);
      }
    } else {
      rawResults = groups.flat();
    }
  }

  // Build availability indexes (Plex + Sonarr library for per-season stats)
  const [plexData, sonarrLib] = await Promise.all([
    settings.plexUrl && settings.plexToken
      ? getPlexLibrary(settings).catch((err) => {
          warnings.push(`Plex: ${err.message}`);
          return null;
        })
      : useDemo
        ? Promise.resolve(getDemoPlexLibrary())
        : Promise.resolve(null),
    hasSonarr && (mediaFilter === 'all' || mediaFilter === 'tv')
      ? getSonarrLibrary(settings).catch(() => [])
      : Promise.resolve([]),
  ]);

  const plexIndex = plexData ? buildPlexIndex(plexData.items || []) : null;
  const sonarrByTvdb = new Map(sonarrLib.map((s) => [String(s.externalId), s]));

  const allRequests = store.listRequests();
  const reqMap = new Map();
  for (const r of allRequests) {
    const key = `${r.mediaType}:${r.externalId}`;
    if (!reqMap.has(key)) reqMap.set(key, []);
    reqMap.get(key).push(r);
  }

  const results = rawResults.map((item) => {
    const plexMatch = plexIndex ? plexIndex.match(item) : null;
    const reqList = reqMap.get(`${item.mediaType}:${item.externalId}`) || [];

    if (item.mediaType === 'tv') {
      const sonarrEntry = sonarrByTvdb.get(String(item.externalId)) || null;
      const tvOverlay = buildTvAvailability(item, plexMatch, sonarrEntry, reqList);
      return {
        ...item,
        ...tvOverlay,
      };
    }

    // Movie availability
    const reqMatch = reqList.find((r) => r.status !== 'denied') || null;
    let availability = { state: 'none', label: '' };

    if (plexMatch || item.onPlex) {
      availability = {
        state: 'on_plex',
        label: 'On Plex',
        plexSection: plexMatch?.sectionTitle || item.plexSection || 'Plex',
      };
    } else if (item.arrHasFile) {
      availability = {
        state: 'available',
        label: 'Available',
      };
    } else if (item.inArr) {
      availability = {
        state: 'downloading',
        label: item.arrMonitored ? 'Downloading' : 'In Library',
      };
    } else if (reqMatch) {
      availability = {
        state:
          reqMatch.status === 'available'
            ? 'on_plex'
            : reqMatch.status === 'approved'
              ? 'downloading'
              : 'requested',
        label:
          reqMatch.status === 'available'
            ? 'Available'
            : reqMatch.status === 'approved'
              ? 'Approved'
              : 'Requested',
        requestId: reqMatch.id,
        votes: reqMatch.votes,
        requestedBy: reqMatch.requestedBy,
      };
    }

    return {
      ...item,
      availability,
    };
  });

  return {
    results,
    warnings,
    demo: useDemo,
  };
}

export async function getTvDetailsForLibraryItem(store, { tvdbId = '', imdbId = '', title = '', year = null }) {
  const settings = store.getSettings();
  const hasSonarr = Boolean(settings.sonarrUrl && settings.sonarrApiKey);
  const useDemo = settings.demoMode && !hasSonarr;

  const [plexData, sonarrLib] = await Promise.all([
    settings.plexUrl && settings.plexToken
      ? getPlexLibrary(settings).catch(() => null)
      : useDemo
        ? Promise.resolve(getDemoPlexLibrary())
        : Promise.resolve(null),
    hasSonarr ? getSonarrLibrary(settings).catch(() => []) : Promise.resolve([]),
  ]);

  const plexIndex = plexData ? buildPlexIndex(plexData.items || []) : null;
  let lookupItem = null;

  if (useDemo) {
    const candidates = searchDemo(title || '', 'tv');
    lookupItem =
      candidates.find((c) => tvdbId && String(c.externalId) === String(tvdbId)) ||
      candidates.find((c) => imdbId && c.imdbId === imdbId) ||
      candidates[0] ||
      null;
  } else if (hasSonarr) {
    if (tvdbId) {
      const byTvdb = await searchSonarr(settings, `tvdb:${tvdbId}`).catch(() => []);
      lookupItem =
        byTvdb.find((s) => String(s.externalId) === String(tvdbId)) || byTvdb[0] || null;
    }
    if (!lookupItem && title) {
      const byTitle = await searchSonarr(settings, title).catch(() => []);
      lookupItem =
        byTitle.find((s) => imdbId && s.imdbId === imdbId) ||
        byTitle.find(
          (s) =>
            s.title.toLowerCase() === title.toLowerCase() &&
            (!year || Number(s.year) === Number(year))
        ) ||
        byTitle[0] ||
        null;
    }
  }

  const resolvedTvdbId = String(lookupItem?.externalId || tvdbId || '');
  const sonarrEntry = resolvedTvdbId
    ? sonarrLib.find((s) => String(s.externalId) === resolvedTvdbId) || null
    : null;

  const baseItem = lookupItem || {
    mediaType: 'tv',
    externalId: resolvedTvdbId,
    imdbId: imdbId || sonarrEntry?.imdbId || '',
    title: title || sonarrEntry?.title || 'Untitled',
    year: year ? Number(year) : sonarrEntry?.year || null,
    overview: sonarrEntry?.overview || '',
    posterUrl: sonarrEntry?.posterUrl || '',
    seasons: (sonarrEntry?.seasonDetails || []).map((sd) => sd.seasonNumber),
    seasonDetails: sonarrEntry?.seasonDetails || [],
    seasonCount: sonarrEntry?.seasonCount || 0,
    inArr: Boolean(sonarrEntry),
    arrId: sonarrEntry?.arrId || null,
  };

  const plexMatch = plexIndex ? plexIndex.match(baseItem) : null;
  const reqList = resolvedTvdbId
    ? store.getRequestsByExternal('tv', resolvedTvdbId)
    : [];

  const tvOverlay = buildTvAvailability(baseItem, plexMatch, sonarrEntry, reqList);

  return {
    canRequest: Boolean(resolvedTvdbId && (hasSonarr || useDemo)),
    sonarrConfigured: hasSonarr || useDemo,
    item: {
      ...baseItem,
      ...tvOverlay,
      posterUrl: plexMatch?.posterUrl || baseItem.posterUrl || '',
    },
  };
}

export async function syncRequestsWithMedia(store) {
  const settings = store.getSettings();
  invalidateAllCaches();

  const [plexData, radarrLib, sonarrLib] = await Promise.all([
    settings.plexUrl && settings.plexToken
      ? getPlexLibrary(settings, { forceRefresh: true }).catch(() => ({ items: [] }))
      : settings.demoMode
        ? Promise.resolve(getDemoPlexLibrary())
        : Promise.resolve({ items: [] }),
    settings.radarrUrl && settings.radarrApiKey
      ? getRadarrLibrary(settings, { forceRefresh: true }).catch(() => [])
      : Promise.resolve([]),
    settings.sonarrUrl && settings.sonarrApiKey
      ? getSonarrLibrary(settings, { forceRefresh: true }).catch(() => [])
      : Promise.resolve([]),
  ]);

  const plexIndex = buildPlexIndex(plexData.items || []);
  const radarrMap = new Map(radarrLib.map((m) => [String(m.externalId), m]));
  const sonarrMap = new Map(sonarrLib.map((s) => [String(s.externalId), s]));

  const requests = store.listRequests();
  let updatedCount = 0;

  for (const req of requests) {
    if (req.status === 'denied' || req.status === 'available') continue;

    const plexMatch = plexIndex.match(req);

    if (req.mediaType === 'movie') {
      const arrEntry = radarrMap.get(String(req.externalId));
      if (plexMatch || arrEntry?.hasFile) {
        store.updateRequestStatus(req.id, {
          status: 'available',
          arrId: arrEntry?.arrId ?? req.arrId,
        });
        updatedCount++;
      } else {
        if (arrEntry && req.status === 'pending') {
          store.updateRequestStatus(req.id, {
            status: 'approved',
            arrId: arrEntry.arrId,
          });
          updatedCount++;
        }
        // Backfill or refresh release status (upcoming / in_cinemas / released) via Radarr
        if (
          settings.radarrUrl &&
          settings.radarrApiKey &&
          (!req.releaseStatus || req.releaseStatus !== 'released')
        ) {
          const info = await lookupRadarrMovieByTmdb(settings, req.externalId).catch(() => null);
          if (
            info &&
            (info.releaseStatus !== req.releaseStatus ||
              info.releaseDate !== req.releaseDate ||
              info.digitalRelease !== req.digitalRelease)
          ) {
            store.updateRequestReleaseInfo(req.id, info);
          }
        }
      }
      continue;
    }

    // TV show: season-aware availability check
    const arrEntry = sonarrMap.get(String(req.externalId));
    const availableSet = new Set([
      ...(plexMatch?.availableSeasons || []),
      ...(arrEntry?.availableSeasons || []),
    ]);
    const monitoredSet = new Set(
      (arrEntry?.seasonDetails || [])
        .filter((sd) => sd.monitored)
        .map((sd) => sd.seasonNumber)
    );

    const targetSeasons = Array.isArray(req.seasons) && req.seasons.length > 0
      ? req.seasons.map(Number)
      : (arrEntry?.seasonDetails || []).map((sd) => sd.seasonNumber);

    if (targetSeasons.length > 0 && (availableSet.size > 0 || monitoredSet.size > 0)) {
      const allAvailable = targetSeasons.every((s) => availableSet.has(s));
      const allMonitoredOrAvail = targetSeasons.every(
        (s) => availableSet.has(s) || monitoredSet.has(s)
      );

      if (allAvailable) {
        store.updateRequestStatus(req.id, {
          status: 'available',
          arrId: arrEntry?.arrId ?? req.arrId,
        });
        updatedCount++;
      } else if (arrEntry && req.status === 'pending' && allMonitoredOrAvail) {
        store.updateRequestStatus(req.id, {
          status: 'approved',
          arrId: arrEntry.arrId,
        });
        updatedCount++;
      }
    } else if (!Array.isArray(req.seasons) && (plexMatch || arrEntry?.hasFile)) {
      // Fallback when no per-season metadata exists and request was for "all"
      store.updateRequestStatus(req.id, {
        status: 'available',
        arrId: arrEntry?.arrId ?? req.arrId,
      });
      updatedCount++;
    }
  }

  return {
    updatedCount,
    plexCount: (plexData.items || []).length,
    radarrCount: radarrLib.length,
    sonarrCount: sonarrLib.length,
  };
}

export async function getActiveDownloads(store) {
  const settings = store.getSettings();
  const hasRadarr = Boolean(settings.radarrUrl && settings.radarrApiKey);
  const hasSonarr = Boolean(settings.sonarrUrl && settings.sonarrApiKey);
  const useDemo = settings.demoMode && !hasRadarr && !hasSonarr;

  if (useDemo) {
    return {
      items: getDemoDownloads(),
      warnings: [],
      configured: { radarr: false, sonarr: false },
      demo: true,
      updatedAt: new Date().toISOString(),
    };
  }

  const warnings = [];
  const [radarrItems, sonarrItems] = await Promise.all([
    hasRadarr
      ? getRadarrQueue(settings).catch((err) => {
          warnings.push(`Radarr: ${err.message}`);
          return [];
        })
      : Promise.resolve([]),
    hasSonarr
      ? getSonarrQueue(settings).catch((err) => {
          warnings.push(`Sonarr: ${err.message}`);
          return [];
        })
      : Promise.resolve([]),
  ]);

  const rank = (item) => {
    if (item.trackedState === 'importing' || item.trackedState === 'importpending') return 0;
    if (item.status === 'downloading') return 1;
    if (item.status === 'queued') return 2;
    if (item.status === 'paused') return 3;
    return 4;
  };

  const items = [...radarrItems, ...sonarrItems].sort(
    (a, b) => rank(a) - rank(b) || b.progress - a.progress
  );

  return {
    items,
    warnings,
    configured: { radarr: hasRadarr, sonarr: hasSonarr },
    demo: false,
    updatedAt: new Date().toISOString(),
  };
}

const state = {
  bootstrap: null,
  activeTab: 'discover',
  searchQuery: '',
  searchType: 'all',
  searchResults: [],
  library: null,
  librarySection: 'all',
  libraryFilter: '',
  librarySort: 'added',
  requests: [],
  requestStatusFilter: 'pending',
  downloads: [],
  downloadsFilter: 'all',
  downloadsTimer: null,
  guestName: localStorage.getItem('pq_guest_name') || '',
  modalItem: null,
  modalSeasonsMode: 'all',
  modalSelectedSeasons: new Set(),
  approveTarget: null,
  arrOptions: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message, type = 'info') {
  const container = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

async function api(url, options = {}) {
  const opts = {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function setGuestName(name) {
  const clean = String(name || '').trim().slice(0, 60);
  state.guestName = clean;
  if (clean) localStorage.setItem('pq_guest_name', clean);
  else localStorage.removeItem('pq_guest_name');
  updateGuestChip();
}

function updateGuestChip() {
  const chip = $('#guest-name-chip');
  if (state.guestName) {
    $('#guest-name-label').textContent = state.guestName;
    chip.classList.remove('hidden');
  } else {
    chip.classList.add('hidden');
  }
}

function openModal(id) {
  $(id).classList.remove('hidden');
  document.body.classList.add('modal-open');
}

function closeAllModals() {
  $$('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
  document.body.classList.remove('modal-open');
}

// ---------- Bootstrap & Auth ----------

async function loadBootstrap() {
  const data = await api('/api/bootstrap');
  state.bootstrap = data;

  document.title = `${data.appTitle} — Media Requests`;
  $$('[data-app-title]').forEach((el) => (el.textContent = data.appTitle));

  if (!data.auth.isGuestAuthorized) {
    $('#guest-gate').classList.remove('hidden');
    $('#app-shell').classList.add('hidden');
    return;
  }

  $('#guest-gate').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');

  // Demo badge
  $('#demo-pill').classList.toggle('hidden', !data.demoMode);

  // Admin state
  const isAdmin = data.auth.isAdmin;
  const adminBtn = $('#admin-toggle-btn');
  adminBtn.textContent = isAdmin ? 'Admin ✓' : 'Admin';
  adminBtn.classList.toggle('is-admin', isAdmin);
  $('#settings-tab-btn').classList.toggle('hidden', !isAdmin);
  $('#sync-now-btn').classList.toggle('hidden', !isAdmin);

  // Pending badge
  const pendingBadge = $('#pending-count-badge');
  if (data.counts.pending > 0) {
    pendingBadge.textContent = data.counts.pending > 99 ? '99+' : String(data.counts.pending);
    pendingBadge.classList.remove('hidden');
  } else {
    pendingBadge.classList.add('hidden');
  }

  // Setup banner if nothing configured & not in demo mode
  const anyConfigured = data.configured.plex || data.configured.radarr || data.configured.sonarr;
  $('#setup-banner').classList.toggle('hidden', anyConfigured || data.demoMode);

  updateGuestChip();

  // Check active download count in the background so the Downloads badge lights up immediately
  if (data.configured.radarr || data.configured.sonarr || data.demoMode) {
    loadDownloads({ silent: true });
  }

  // If in demo mode and no search yet, show the demo catalog right away!
  if (data.demoMode && !state.searchQuery && state.searchResults.length === 0) {
    runSearch('');
  } else if (!state.searchQuery && state.searchResults.length === 0) {
    renderSearchResults();
  }
}

function stopDownloadsPolling() {
  if (state.downloadsTimer) {
    clearInterval(state.downloadsTimer);
    state.downloadsTimer = null;
  }
}

function switchTab(tabName) {
  if (tabName === 'settings' && !state.bootstrap?.auth?.isAdmin) {
    openModal('#admin-modal');
    return;
  }
  stopDownloadsPolling();
  state.activeTab = tabName;
  $$('.tab').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $$('.tab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
  });

  if (tabName === 'library') {
    loadLibrary(false);
  } else if (tabName === 'requests') {
    loadRequests();
  } else if (tabName === 'downloads') {
    loadDownloads({ silent: false });
    state.downloadsTimer = setInterval(() => {
      if (state.activeTab === 'downloads' && !document.hidden) {
        loadDownloads({ silent: true });
      }
    }, 10000);
  } else if (tabName === 'settings') {
    loadAdminSettings();
  }
}

// ---------- Search & Discover ----------

let searchTimer = null;

async function runSearch(query = state.searchQuery) {
  state.searchQuery = query;
  const q = query.trim();
  const isDemo = Boolean(state.bootstrap?.demoMode);
  const canSearchReal = Boolean(state.bootstrap?.configured?.radarr || state.bootstrap?.configured?.sonarr);

  if (!q && !isDemo) {
    state.searchResults = [];
    $('#search-status-text').textContent = '';
    $('#search-warnings').classList.add('hidden');
    renderSearchResults();
    return;
  }

  if (!canSearchReal && !isDemo) {
    state.searchResults = [];
    $('#search-status-text').textContent = '';
    renderSearchResults('Connect Radarr or Sonarr in Admin Settings (or enable Demo Mode) to search.');
    return;
  }

  $('#search-status-text').textContent = 'Searching...';
  try {
    const data = await api(
      `/api/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(state.searchType)}`
    );
    state.searchResults = data.results || [];
    const warnEl = $('#search-warnings');
    if (data.warnings?.length) {
      warnEl.textContent = data.warnings.join(' • ');
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
    $('#search-status-text').textContent = q
      ? `${state.searchResults.length} result${state.searchResults.length === 1 ? '' : 's'}`
      : isDemo
        ? 'Showing Demo Catalog — try searching or requesting!'
        : '';
    renderSearchResults();
  } catch (err) {
    $('#search-status-text').textContent = '';
    toast(err.message, 'error');
  }
}

function renderPosterEl(posterUrl, title) {
  if (posterUrl) {
    return `<img class="poster-img" src="${esc(posterUrl)}" alt="${esc(title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.classList.remove('hidden');" />
            <div class="poster-fallback hidden">${esc(title)}</div>`;
  }
  return `<div class="poster-fallback">${esc(title)}</div>`;
}

function formatReleaseDate(dateStr) {
  if (!dateStr) return '';
  const match = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function renderReleaseBadge(item) {
  if (!item || !item.releaseStatus || item.releaseStatus === 'released') return '';
  if (item.releaseStatus === 'upcoming') {
    const dt = formatReleaseDate(item.releaseDate);
    return `<span class="badge badge-upcoming">${esc(dt ? `Unreleased · ${dt}` : 'Unreleased · TBA')}</span>`;
  }
  if (item.releaseStatus === 'in_cinemas') {
    const dig = formatReleaseDate(item.digitalRelease);
    return `<span class="badge badge-cinemas">${esc(dig ? `In Theaters · Digital ${dig}` : 'In Theaters')}</span>`;
  }
  return '';
}

function renderSearchResults(customEmptyMsg = null) {
  const grid = $('#search-results');
  const empty = $('#search-empty');

  if (state.searchResults.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    if (customEmptyMsg) {
      $('#search-empty-title').textContent = 'Search not connected yet';
      $('#search-empty-sub').textContent = customEmptyMsg;
    } else if (state.searchQuery.trim()) {
      $('#search-empty-title').textContent = `No matches for "${state.searchQuery.trim()}"`;
      $('#search-empty-sub').textContent = 'Try a different title, year, or switch the Movies / TV filter.';
    } else {
      $('#search-empty-title').textContent = 'Start typing to search';
      $('#search-empty-sub').textContent =
        'Results come straight from Radarr & Sonarr and check your Plex library automatically.';
    }
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = state.searchResults
    .map((item, idx) => {
      const av = item.availability || { state: 'none', label: '' };
      const typeLabel = item.mediaType === 'tv' ? 'TV' : 'MOVIE';

      let statusBadge = '';
      let footerHtml = '';

      if (av.state === 'on_plex' || av.state === 'available') {
        statusBadge = `<span class="badge badge-plex">✓ ${esc(av.label || 'On Plex')}</span>`;
        footerHtml = `<div class="status-pill-btn status-pill-plex">Ready on ${esc(av.plexSection || 'Plex')}</div>`;
      } else if (av.state === 'partial') {
        statusBadge = `<span class="badge badge-partial">${esc(av.label || 'Partial')}</span>`;
        const missing = item.missingSeasons || av.missingSeasons || [];
        const btnLabel =
          missing.length === 1
            ? `+ Request Season ${missing[0]}`
            : `+ Request Seasons (${missing.length} left)`;
        footerHtml = `<button class="btn btn-primary btn-sm btn-block" data-action="open-request" data-idx="${idx}">${esc(btnLabel)}</button>`;
      } else if (av.state === 'downloading') {
        statusBadge = `<span class="badge badge-downloading">↓ ${esc(av.label || 'Downloading')}</span>`;
        footerHtml = `<div class="status-pill-btn status-pill-progress">${esc(av.label || 'Downloading')}</div>`;
      } else if (av.state === 'requested') {
        const voteLabel = av.votes > 1 ? ` · ${av.votes}` : '';
        statusBadge = `<span class="badge badge-requested">${esc(av.label || 'Requested')}${voteLabel}</span>`;
        footerHtml = `<button class="btn btn-secondary btn-sm btn-block" data-action="upvote-search" data-req-id="${av.requestId}">+1 Want this too (${av.votes || 1})</button>`;
      } else {
        footerHtml = `<button class="btn btn-primary btn-sm btn-block" data-action="open-request" data-idx="${idx}">+ Request</button>`;
      }

      const metaParts = [];
      if (item.year) metaParts.push(item.year);
      if (item.rating) metaParts.push(`★ ${Number(item.rating).toFixed(1)}`);
      if (item.mediaType === 'tv' && item.seasonCount) {
        metaParts.push(`${item.seasonCount} season${item.seasonCount === 1 ? '' : 's'}`);
      } else if (item.runtime) {
        metaParts.push(`${item.runtime}m`);
      }

      const releaseBadge =
        av.state !== 'on_plex' && av.state !== 'available' ? renderReleaseBadge(item) : '';

      return `
        <article class="media-card">
          <div class="poster-wrap">
            ${renderPosterEl(item.posterUrl, item.title)}
            <div class="poster-badges">
              <span class="badge badge-neutral">${typeLabel}</span>
              ${statusBadge}
            </div>
          </div>
          <div class="card-body">
            <h3 class="card-title" title="${esc(item.title)}">${esc(item.title)}</h3>
            <div class="card-meta">${esc(metaParts.join(' • '))}</div>
            ${releaseBadge ? `<div class="card-release-row">${releaseBadge}</div>` : ''}
            ${item.overview ? `<p class="card-overview">${esc(item.overview)}</p>` : ''}
            <div class="card-footer">${footerHtml}</div>
          </div>
        </article>
      `;
    })
    .join('');
}

// ---------- Request Modal ----------

function getModalSeasonStatuses(item) {
  if (Array.isArray(item.seasonStatuses) && item.seasonStatuses.length > 0) {
    return item.seasonStatuses;
  }
  return (item.seasons || []).map((num) => ({ seasonNumber: num, status: 'missing' }));
}

function getModalMissingSeasons(item) {
  return getModalSeasonStatuses(item)
    .filter((s) => s.status === 'missing')
    .map((s) => s.seasonNumber);
}

function formatSeasonRange(nums) {
  if (!Array.isArray(nums) || nums.length === 0) return '';
  const sorted = [...nums].sort((a, b) => a - b);
  if (sorted.length === 1) return `S${sorted[0]}`;
  const isContiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1);
  if (isContiguous) return `S${sorted[0]}–S${sorted[sorted.length - 1]}`;
  return sorted.map((n) => `S${n}`).join(', ');
}

function openRequestModal(item) {
  state.modalItem = item;
  const statuses = item.mediaType === 'tv' ? getModalSeasonStatuses(item) : [];
  const missing = statuses.filter((s) => s.status === 'missing').map((s) => s.seasonNumber);
  const hasExistingSeasons = statuses.some((s) => s.status !== 'missing');

  // If some seasons are already on Plex/Sonarr, default to selecting all missing seasons explicitly
  if (hasExistingSeasons) {
    state.modalSeasonsMode = 'custom';
    state.modalSelectedSeasons = new Set(missing);
  } else {
    state.modalSeasonsMode = 'all';
    state.modalSelectedSeasons = new Set(missing);
  }

  $('#req-modal-type').textContent = item.mediaType === 'tv' ? 'TV SHOW' : 'MOVIE';
  $('#req-modal-title').textContent = item.title;
  const meta = [item.year, item.genres?.join(', ')].filter(Boolean).join(' • ');
  $('#req-modal-meta').textContent = meta;
  $('#req-modal-overview').textContent = item.overview || '';

  const poster = $('#req-modal-poster');
  if (item.posterUrl) {
    poster.src = item.posterUrl;
    poster.classList.remove('hidden');
  } else {
    poster.classList.add('hidden');
  }

  const releaseNotice = $('#req-release-notice');
  if (item.releaseStatus === 'upcoming') {
    const dt = formatReleaseDate(item.releaseDate);
    releaseNotice.textContent = dt
      ? `Heads up: not released yet (expected ${dt}). You can still request it now and it'll be added once available.`
      : `Heads up: this title hasn't been released yet (date TBA). You can still request it now.`;
    releaseNotice.classList.remove('hidden');
  } else if (item.releaseStatus === 'in_cinemas') {
    const dig = formatReleaseDate(item.digitalRelease);
    releaseNotice.textContent = dig
      ? `Currently in theaters — expected on digital around ${dig}. You can still request it now.`
      : `Currently in theaters (not out digitally yet). You can still request it and it'll grab once available.`;
    releaseNotice.classList.remove('hidden');
  } else {
    releaseNotice.classList.add('hidden');
  }

  // TV seasons picker (show whenever there are multiple seasons OR any existing season statuses)
  const seasonsBlock = $('#req-seasons-block');
  if (item.mediaType === 'tv' && (statuses.length > 1 || hasExistingSeasons)) {
    seasonsBlock.classList.remove('hidden');
    renderSeasonChips(item);
  } else {
    seasonsBlock.classList.add('hidden');
  }

  $('#req-name-input').value = state.guestName;
  $('#req-note-input').value = '';
  $('#req-modal-error').classList.add('hidden');
  $('#req-submit-btn').disabled = false;
  $('#req-submit-btn').textContent = state.bootstrap?.autoApprove
    ? 'Request & Add Now'
    : 'Submit Request';

  openModal('#request-modal');
  setTimeout(() => {
    if (!state.guestName) $('#req-name-input').focus();
    else $('#req-note-input').focus();
  }, 50);
}

function renderSeasonChips(item) {
  const statuses = getModalSeasonStatuses(item);
  const missing = statuses.filter((s) => s.status === 'missing').map((s) => s.seasonNumber);
  const hasExisting = statuses.some((s) => s.status !== 'missing');

  const allBtn = $('#seasons-all-btn');
  if (missing.length <= 1 && hasExisting) {
    allBtn.classList.add('hidden');
  } else {
    allBtn.classList.remove('hidden');
    allBtn.textContent = hasExisting ? `All Missing (${missing.length})` : 'All Seasons';
    const allMissingSelected =
      state.modalSeasonsMode === 'all' ||
      (missing.length > 0 && missing.every((n) => state.modalSelectedSeasons.has(n)));
    allBtn.classList.toggle('active', allMissingSelected);
  }

  const list = $('#seasons-chips');
  list.innerHTML = statuses
    .map((st) => {
      const s = st.seasonNumber;
      if (st.status === 'on_plex' || st.status === 'available') {
        return `<button type="button" class="season-chip is-plex" disabled title="Already on Plex">S${s} ✓ On Plex</button>`;
      }
      if (st.status === 'downloading') {
        return `<button type="button" class="season-chip is-downloading" disabled title="Already monitored in Sonarr">S${s} ↓ Downloading</button>`;
      }
      if (st.status === 'requested') {
        return `<button type="button" class="season-chip is-requested" disabled title="Already requested">S${s} • Requested</button>`;
      }
      const active =
        (hasExisting && state.modalSelectedSeasons.has(s)) ||
        (!hasExisting && state.modalSeasonsMode === 'custom' && state.modalSelectedSeasons.has(s));
      return `<button type="button" class="season-chip ${active ? 'active' : ''}" data-season="${s}">S${s}</button>`;
    })
    .join('');
}

// ---------- On Plex Library ----------

async function loadLibrary(forceRefresh = false) {
  const btn = $('#library-refresh-btn');
  btn.disabled = true;
  btn.textContent = 'Refreshing...';
  try {
    const data = await api(`/api/library${forceRefresh ? '?refresh=1' : ''}`);
    state.library = data;

    const badge = $('#library-count-badge');
    if (data.items?.length) {
      badge.textContent = data.items.length;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    if (data.source === 'plex') {
      $('#library-heading').textContent = 'Currently on Plex';
      $('#library-subheading').textContent = `${data.items.length} titles ready to watch on Plex.`;
    } else if (data.source === 'demo') {
      $('#library-heading').textContent = 'Currently on Plex (Demo)';
      $('#library-subheading').textContent = `${data.items.length} sample titles in the demo Plex library.`;
    } else if (data.source === 'arr') {
      $('#library-heading').textContent = 'Downloaded Library (Radarr & Sonarr)';
      $('#library-subheading').textContent =
        'Showing downloaded titles from Radarr/Sonarr. Connect Plex in Settings for live Plex libraries.';
    } else {
      $('#library-heading').textContent = 'Currently on Plex';
      $('#library-subheading').textContent = 'Connect Plex in Admin Settings to see what is available to watch.';
    }

    renderLibrarySections();
    renderLibraryGrid();
  } catch (err) {
    toast(`Could not load library: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Refresh';
  }
}

function renderLibrarySections() {
  const container = $('#library-sections');
  const sections = state.library?.sections || [];
  if (sections.length === 0) {
    container.innerHTML = '';
    return;
  }
  const pills = [{ id: 'all', title: `All (${state.library.items.length})` }, ...sections];
  container.innerHTML = pills
    .map(
      (s) =>
        `<button type="button" class="filter-pill ${state.librarySection === s.id ? 'active' : ''}" data-section="${esc(s.id)}">${esc(s.title)}</button>`
    )
    .join('');
}

function renderLibraryGrid() {
  const grid = $('#library-grid');
  const empty = $('#library-empty');
  const allItems = state.library?.items || [];

  const q = state.libraryFilter.trim().toLowerCase();
  let filtered = allItems.filter((item) => {
    if (state.librarySection !== 'all' && item.sectionId !== state.librarySection) return false;
    if (q) {
      const hay = `${item.title} ${item.year || ''} ${(item.genres || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.librarySort === 'title') {
    filtered.sort((a, b) => a.title.localeCompare(b.title));
  } else if (state.librarySort === 'year') {
    filtered.sort((a, b) => (b.year || 0) - (a.year || 0));
  } else {
    filtered.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    if (allItems.length > 0) {
      $('#library-empty-title').textContent = 'No matching titles';
      $('#library-empty-sub').textContent = 'Try clearing your filter or switching library sections.';
    } else {
      $('#library-empty-title').textContent = 'No library items yet';
      $('#library-empty-sub').textContent = 'Connect Plex (or Radarr/Sonarr) in Admin Settings.';
    }
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = filtered
    .slice(0, 200)
    .map((item) => {
      const tvSeasonInfo =
        item.mediaType === 'tv'
          ? item.availableSeasons?.length
            ? `${formatSeasonRange(item.availableSeasons)}${item.episodeCount ? ` · ${item.episodeCount} ep` : ''}`
            : item.seasonCount
              ? `${item.seasonCount}S${item.episodeCount ? ` · ${item.episodeCount} ep` : ''}`
              : ''
          : '';
      const meta = [
        item.year,
        item.rating ? `★ ${Number(item.rating).toFixed(1)}` : '',
        tvSeasonInfo,
      ]
        .filter(Boolean)
        .join(' • ');

      return `
        <article class="media-card clickable" tabindex="0" role="button" data-rating-key="${esc(item.ratingKey)}">
          <div class="poster-wrap">
            ${renderPosterEl(item.posterUrl, item.title)}
            <div class="poster-badges">
              <span class="badge badge-neutral">${esc(item.sectionTitle || (item.mediaType === 'tv' ? 'TV' : 'MOVIE'))}</span>
              <span class="badge badge-plex">✓ On Plex</span>
            </div>
          </div>
          <div class="card-body">
            <h3 class="card-title" title="${esc(item.title)}">${esc(item.title)}</h3>
            <div class="card-meta">${esc(meta)}</div>
            ${item.genres?.length ? `<div class="card-meta">${esc(item.genres.slice(0, 3).join(', '))}</div>` : ''}
          </div>
        </article>
      `;
    })
    .join('');
}

let detailsLoadToken = 0;

async function openLibraryDetails(item) {
  const token = ++detailsLoadToken;
  state.detailsItem = item;
  state.detailsEnrichedTv = null;

  $('#details-section-badge').textContent = item.sectionTitle || (item.mediaType === 'tv' ? 'TV SHOW' : 'MOVIE');
  $('#details-title').textContent = item.title;

  const poster = $('#details-poster');
  if (item.posterUrl) {
    poster.src = item.posterUrl;
    poster.classList.remove('hidden');
  } else {
    poster.classList.add('hidden');
  }

  const cr = $('#details-content-rating');
  if (item.contentRating) {
    cr.textContent = item.contentRating;
    cr.classList.remove('hidden');
  } else {
    cr.classList.add('hidden');
  }

  const taglineEl = $('#details-tagline');
  if (item.tagline) {
    taglineEl.textContent = `“${item.tagline}”`;
    taglineEl.classList.remove('hidden');
  } else {
    taglineEl.classList.add('hidden');
  }

  const metaParts = [];
  if (item.year) metaParts.push(String(item.year));
  if (item.rating) metaParts.push(`★ ${Number(item.rating).toFixed(1)}`);
  if (item.mediaType === 'movie' && item.runtime) {
    const h = Math.floor(item.runtime / 60);
    const m = item.runtime % 60;
    metaParts.push(h ? `${h}h ${m}m` : `${m}m`);
  }
  if (item.mediaType === 'tv') {
    if (item.availableSeasons?.length) {
      metaParts.push(`${formatSeasonRange(item.availableSeasons)} on Plex`);
    } else if (item.seasonCount) {
      metaParts.push(`${item.seasonCount} season${item.seasonCount === 1 ? '' : 's'}`);
    }
    if (item.episodeCount) {
      metaParts.push(`${item.episodeCount} episode${item.episodeCount === 1 ? '' : 's'}`);
    }
  }
  if (item.addedAt) {
    metaParts.push(`Added ${new Date(item.addedAt).toLocaleDateString()}`);
  }
  $('#details-meta-pills').textContent = metaParts.join(' • ');

  const genresEl = $('#details-genres');
  genresEl.innerHTML = (item.genres || [])
    .slice(0, 6)
    .map((g) => `<span class="genre-tag">${esc(g)}</span>`)
    .join('');

  $('#details-summary').textContent = item.summary || 'No summary available.';

  const creditRows = [];
  if (item.studio) creditRows.push(`<div><strong>Studio / Network:</strong> ${esc(item.studio)}</div>`);
  if (item.directors?.length) creditRows.push(`<div><strong>Director:</strong> ${esc(item.directors.join(', '))}</div>`);
  if (item.cast?.length) creditRows.push(`<div><strong>Cast:</strong> ${esc(item.cast.join(', '))}</div>`);
  const creditsEl = $('#details-credits');
  if (creditRows.length) {
    creditsEl.innerHTML = creditRows.join('');
    creditsEl.classList.remove('hidden');
  } else {
    creditsEl.classList.add('hidden');
  }

  const tvBox = $('#details-tv-section');
  const tvStatus = $('#details-tv-status');
  const tvSeasonsEl = $('#details-tv-seasons');
  const tvActionsEl = $('#details-tv-actions');

  if (item.mediaType !== 'tv') {
    tvBox.classList.add('hidden');
    openModal('#details-modal');
    return;
  }

  // Show what we already know from Plex immediately while querying Sonarr for any missing seasons
  tvBox.classList.remove('hidden');
  tvStatus.textContent = 'Checking for additional seasons...';
  tvSeasonsEl.innerHTML = (item.availableSeasons || [])
    .map((s) => `<span class="season-chip is-plex">S${s} ✓ On Plex</span>`)
    .join('');
  tvActionsEl.innerHTML = '';

  openModal('#details-modal');

  try {
    const params = new URLSearchParams();
    if (item.tvdbId) params.set('tvdbId', item.tvdbId);
    if (item.imdbId) params.set('imdbId', item.imdbId);
    if (item.title) params.set('title', item.title);
    if (item.year) params.set('year', String(item.year));

    const data = await api(`/api/library/tv-details?${params.toString()}`);
    if (token !== detailsLoadToken) return; // Modal closed or another item opened

    const enriched = data.item;
    state.detailsEnrichedTv = enriched;

    if (!item.summary && enriched.overview) {
      $('#details-summary').textContent = enriched.overview;
    }

    const statuses = enriched.seasonStatuses || [];
    const missing = enriched.missingSeasons || [];
    const av = enriched.availability || {};

    if (statuses.length > 0) {
      tvSeasonsEl.innerHTML = statuses
        .map((st) => {
          const s = st.seasonNumber;
          if (st.status === 'on_plex' || st.status === 'available') {
            return `<span class="season-chip is-plex">S${s} ✓ On Plex</span>`;
          }
          if (st.status === 'downloading') {
            return `<span class="season-chip is-downloading">S${s} ↓ Downloading</span>`;
          }
          if (st.status === 'requested') {
            return `<span class="season-chip is-requested">S${s} • Requested</span>`;
          }
          return `<span class="season-chip">S${s} (Missing)</span>`;
        })
        .join('');
    }

    if (!data.sonarrConfigured) {
      tvStatus.textContent = 'Connect Sonarr in Settings to check for missing seasons.';
      tvActionsEl.innerHTML = '';
    } else if (missing.length > 0 && data.canRequest) {
      const availCount = statuses.filter((s) => s.status === 'on_plex' || s.status === 'available').length;
      tvStatus.textContent = `${availCount} of ${statuses.length} seasons on Plex`;
      const btnText =
        missing.length === 1
          ? `+ Request Season ${missing[0]}`
          : `+ Request Missing Seasons (${formatSeasonRange(missing)})`;
      tvActionsEl.innerHTML = `<button type="button" class="btn btn-primary btn-sm" data-action="details-request-missing">${esc(btnText)}</button>`;
    } else if (av.state === 'requested' && av.requestId) {
      tvStatus.textContent = 'Remaining season(s) already requested';
      tvActionsEl.innerHTML = `<button type="button" class="btn btn-secondary btn-sm" data-action="details-upvote" data-req-id="${av.requestId}">+1 Want this too (${av.votes || 1})</button>`;
    } else if (av.state === 'downloading') {
      tvStatus.textContent = 'Remaining season(s) are currently downloading in Sonarr';
      tvActionsEl.innerHTML = '';
    } else {
      tvStatus.textContent =
        statuses.length > 0
          ? `All ${statuses.length} season${statuses.length === 1 ? '' : 's'} available on Plex`
          : 'Available on Plex';
      tvActionsEl.innerHTML = '';
    }
  } catch (err) {
    if (token !== detailsLoadToken) return;
    tvStatus.textContent = 'Could not check Sonarr for additional seasons.';
  }
}

// ---------- Requests Queue ----------

async function loadRequests() {
  try {
    const statusParam =
      state.requestStatusFilter === 'all' ? '' : `?status=${encodeURIComponent(state.requestStatusFilter)}`;
    const data = await api(`/api/requests${statusParam}`);
    state.requests = data.requests || [];
    renderRequests();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderRequests() {
  const list = $('#requests-list');
  const empty = $('#requests-empty');
  const isAdmin = Boolean(state.bootstrap?.auth?.isAdmin);

  if (state.requests.length === 0) {
    list.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  list.innerHTML = state.requests
    .map((r) => {
      const statusBadge = {
        pending: '<span class="badge badge-requested">Pending</span>',
        approved: '<span class="badge badge-downloading">Approved</span>',
        available: '<span class="badge badge-plex">Available</span>',
        denied: '<span class="badge badge-denied">Denied</span>',
      }[r.status];

      const seasonsLabel =
        r.mediaType === 'tv'
          ? Array.isArray(r.seasons)
            ? r.seasons.length === 1
              ? ` • Season ${r.seasons[0]}`
              : ` • Seasons ${r.seasons.join(', ')}`
            : ' • All Seasons'
          : '';

      const targetApp = r.mediaType === 'movie' ? 'Radarr' : 'Sonarr';

      const thumb = r.posterUrl
        ? `<img class="request-thumb" src="${esc(r.posterUrl)}" alt="${esc(r.title)}" loading="lazy" />`
        : `<div class="request-thumb poster-fallback" style="font-size:0.7rem;padding:8px;">${esc(r.title)}</div>`;

      const adminButtons = isAdmin
        ? `
          ${
            r.status === 'pending'
              ? `
                <button class="btn btn-success btn-sm" data-action="quick-approve" data-id="${r.id}">Approve → ${targetApp}</button>
                <button class="btn btn-secondary btn-sm" data-action="approve-options" data-id="${r.id}" title="Choose folder or quality profile">Options</button>
                <button class="btn btn-danger btn-sm" data-action="deny-req" data-id="${r.id}">Deny</button>
              `
              : ''
          }
          <button class="btn btn-ghost btn-sm" data-action="delete-req" data-id="${r.id}" title="Delete request">Delete</button>
        `
        : '';

      const upvoteBtn =
        r.status === 'pending'
          ? `<button class="upvote-btn" data-action="upvote-req" data-id="${r.id}" title="${esc(r.voters.join(', '))}">▲ ${r.votes}</button>`
          : `<span class="muted-text" title="${esc(r.voters.join(', '))}">▲ ${r.votes}</span>`;

      const releaseBadge = r.status !== 'available' ? renderReleaseBadge(r) : '';

      return `
        <article class="request-row">
          ${thumb}
          <div class="request-info">
            <div class="request-title-line">
              <h3 class="request-title">${esc(r.title)}${r.year ? ` <span class="muted-text">(${r.year})</span>` : ''}</h3>
              <span class="badge badge-neutral">${r.mediaType === 'tv' ? 'TV' : 'MOVIE'}</span>
              ${statusBadge || ''}
              ${releaseBadge}
            </div>
            <p class="request-meta">
              Requested by <strong>${esc(r.requestedBy)}</strong>${esc(seasonsLabel)} • ${esc(timeAgo(r.createdAt))}
            </p>
            ${r.note ? `<div class="request-note">“${esc(r.note)}”</div>` : ''}
            ${r.adminNote ? `<div class="request-admin-note">Admin: ${esc(r.adminNote)}</div>` : ''}
          </div>
          <div class="request-actions">
            ${upvoteBtn}
            ${adminButtons}
          </div>
        </article>
      `;
    })
    .join('');
}

// ---------- Active Downloads (Radarr & Sonarr) ----------

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = b;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatEta(timeleft, estimatedCompletionTime) {
  if (timeleft) {
    // Handles "HH:MM:SS" or "D.HH:MM:SS"
    const clean = String(timeleft).trim();
    const match = clean.match(/^(?:(\d+)\.)?(\d+):(\d+):(\d+)/);
    if (match) {
      const days = Number(match[1] || 0);
      const hrs = Number(match[2] || 0);
      const mins = Number(match[3] || 0);
      const secs = Number(match[4] || 0);
      if (days > 0) return `${days}d ${hrs}h left`;
      if (hrs > 0) return `${hrs}h ${mins}m left`;
      if (mins > 0) return `${mins}m left`;
      if (secs > 0) return `${secs}s left`;
      return 'Almost done';
    }
  }
  if (estimatedCompletionTime) {
    const ms = Date.parse(estimatedCompletionTime) - Date.now();
    if (Number.isFinite(ms) && ms > 0) {
      const mins = Math.ceil(ms / 60000);
      if (mins < 60) return `${mins}m left`;
      const hrs = Math.floor(mins / 60);
      return `${hrs}h ${mins % 60}m left`;
    }
  }
  return '';
}

function getDownloadStatusMeta(item) {
  const ts = item.trackedState || '';
  const st = item.status || '';
  const hasWarn = item.trackedStatus === 'warning' || item.trackedStatus === 'error' || Boolean(item.warning);

  if (ts === 'importing' || ts === 'importpending') {
    return { label: 'Importing', badgeClass: 'badge-plex', fillClass: 'is-importing' };
  }
  if (hasWarn) {
    return { label: 'Attention', badgeClass: 'badge-requested', fillClass: 'is-warning' };
  }
  if (st === 'paused') {
    return { label: 'Paused', badgeClass: 'badge-neutral', fillClass: 'is-paused' };
  }
  if (st === 'queued' || st === 'delay') {
    return { label: 'Queued', badgeClass: 'badge-neutral', fillClass: '' };
  }
  if (st === 'completed') {
    return { label: 'Finishing', badgeClass: 'badge-plex', fillClass: 'is-importing' };
  }
  return { label: 'Downloading', badgeClass: 'badge-downloading', fillClass: '' };
}

async function loadDownloads({ silent = false } = {}) {
  const btn = $('#downloads-refresh-btn');
  if (!silent && btn) {
    btn.disabled = true;
    btn.textContent = 'Refreshing...';
  }
  try {
    const data = await api('/api/downloads');
    state.downloads = data.items || [];

    const badge = $('#downloads-count-badge');
    if (state.downloads.length > 0) {
      badge.textContent = state.downloads.length > 99 ? '99+' : String(state.downloads.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const warnEl = $('#downloads-warnings');
    if (data.warnings?.length) {
      warnEl.textContent = data.warnings.join(' • ');
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }

    if (data.updatedAt) {
      $('#downloads-updated-at').textContent = `Updated ${new Date(data.updatedAt).toLocaleTimeString()}`;
    }

    if (state.activeTab === 'downloads') {
      renderDownloads(data);
    }
  } catch (err) {
    if (!silent) toast(`Could not load downloads: ${err.message}`, 'error');
  } finally {
    if (!silent && btn) {
      btn.disabled = false;
      btn.textContent = 'Refresh';
    }
  }
}

function renderDownloads(meta = null) {
  const list = $('#downloads-list');
  const empty = $('#downloads-empty');
  const items = state.downloads.filter((i) =>
    state.downloadsFilter === 'all' ? true : i.mediaType === state.downloadsFilter
  );

  if (items.length === 0) {
    list.innerHTML = '';
    empty.classList.remove('hidden');
    const configured = meta?.configured || state.bootstrap?.configured || {};
    if (!configured.radarr && !configured.sonarr && !state.bootstrap?.demoMode) {
      $('#downloads-empty-title').textContent = 'Radarr & Sonarr not connected';
      $('#downloads-empty-sub').textContent = 'Connect Radarr or Sonarr in Admin Settings to see live downloads.';
    } else if (state.downloads.length > 0) {
      $('#downloads-empty-title').textContent = 'Nothing in this filter';
      $('#downloads-empty-sub').textContent = 'Switch back to All to see other active downloads.';
    } else {
      $('#downloads-empty-title').textContent = 'Nothing downloading right now';
      $('#downloads-empty-sub').textContent = 'Active downloads from Radarr and Sonarr will show up here automatically.';
    }
    return;
  }

  empty.classList.add('hidden');
  list.innerHTML = items
    .map((item) => {
      const st = getDownloadStatusMeta(item);
      const downloaded = Math.max(0, (item.size || 0) - (item.sizeleft || 0));
      const sizeText = item.size > 0 ? `${formatBytes(downloaded)} / ${formatBytes(item.size)}` : '';
      const eta = formatEta(item.timeleft, item.estimatedCompletionTime);

      const thumb = item.posterUrl
        ? `<img class="download-thumb" src="${esc(item.posterUrl)}" alt="${esc(item.title)}" loading="lazy" />`
        : `<div class="download-thumb poster-fallback" style="font-size:0.68rem;padding:8px;">${esc(item.title)}</div>`;

      return `
        <article class="download-row">
          ${thumb}
          <div class="download-main">
            <div class="download-top">
              <div class="download-title-group">
                <h3 class="download-title">${esc(item.title)}${item.year ? ` <span class="muted-text">(${item.year})</span>` : ''}</h3>
                <span class="badge badge-neutral">${item.mediaType === 'tv' ? 'TV' : 'MOVIE'}</span>
                ${item.quality ? `<span class="badge badge-neutral">${esc(item.quality)}</span>` : ''}
                <span class="badge ${st.badgeClass}">${esc(st.label)}</span>
              </div>
              <span class="muted-text">${esc(item.source)}</span>
            </div>
            ${item.subtitle ? `<p class="download-subtitle">${esc(item.subtitle)}</p>` : ''}
            <div class="progress-track" role="progressbar" aria-valuenow="${item.progress}" aria-valuemin="0" aria-valuemax="100">
              <div class="progress-fill ${st.fillClass}" style="width: ${item.progress}%"></div>
            </div>
            <div class="download-stats">
              <span><span class="download-pct">${item.progress}%</span>${sizeText ? ` • ${esc(sizeText)}` : ''}</span>
              <span>${esc(eta)}</span>
            </div>
            ${item.warning ? `<div class="download-warning">${esc(item.warning)}</div>` : ''}
          </div>
        </article>
      `;
    })
    .join('');
}

async function handleUpvote(reqId) {
  let name = state.guestName;
  if (!name) {
    name = window.prompt('Enter your name to upvote this request:');
    if (!name || !name.trim()) return;
    setGuestName(name);
  }
  try {
    const res = await api(`/api/requests/${reqId}/upvote`, {
      method: 'POST',
      body: { voterName: state.guestName },
    });
    toast(res.added ? 'Upvoted request!' : 'You already voted for this request.', res.added ? 'success' : 'info');
    if (state.activeTab === 'requests') loadRequests();
    if (state.searchResults.length > 0) runSearch(state.searchQuery);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleQuickApprove(reqId, btnEl) {
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Sending...';
  }
  try {
    const res = await api(`/api/requests/${reqId}/approve`, { method: 'POST', body: {} });
    toast(res.message || 'Approved!', 'success');
    await Promise.all([loadRequests(), loadBootstrap()]);
  } catch (err) {
    toast(err.message, 'error');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = 'Approve';
    }
  }
}

async function openApproveOptionsModal(reqId) {
  const req = state.requests.find((r) => r.id === reqId);
  if (!req) return;
  state.approveTarget = req;

  const targetName = req.mediaType === 'movie' ? 'Radarr' : 'Sonarr';
  $('#approve-modal-title').textContent = `Approve "${req.title}"`;
  $('#approve-modal-sub').textContent = `Send directly to ${targetName} and begin searching.`;
  $('#approve-admin-note').value = '';
  $('#approve-error').classList.add('hidden');

  const folderSel = $('#approve-root-folder');
  const profSel = $('#approve-quality-profile');
  folderSel.innerHTML = '<option value="">Loading...</option>';
  profSel.innerHTML = '<option value="">Loading...</option>';
  openModal('#approve-modal');

  try {
    const opts = await api('/api/admin/arr-options');
    const svc = req.mediaType === 'movie' ? opts.radarr : opts.sonarr;
    if (svc.rootFolders?.length) {
      folderSel.innerHTML = svc.rootFolders
        .map(
          (f) =>
            `<option value="${esc(f.path)}" ${f.path === svc.defaultRootFolder ? 'selected' : ''}>${esc(f.path)}</option>`
        )
        .join('');
    } else {
      folderSel.innerHTML = '<option value="">Default (auto)</option>';
    }

    if (svc.qualityProfiles?.length) {
      profSel.innerHTML = svc.qualityProfiles
        .map(
          (p) =>
            `<option value="${p.id}" ${p.id === svc.defaultQualityProfileId ? 'selected' : ''}>${esc(p.name)}</option>`
        )
        .join('');
    } else {
      profSel.innerHTML = '<option value="">Default (auto)</option>';
    }
  } catch (err) {
    folderSel.innerHTML = '<option value="">Default (auto)</option>';
    profSel.innerHTML = '<option value="">Default (auto)</option>';
  }
}

// ---------- Admin Settings ----------

function populateSelect(sel, items, selectedValue, valueKey, labelKey) {
  const options = ['<option value="">Auto (first available)</option>'];
  for (const item of items) {
    const val = String(item[valueKey]);
    const isSel = selectedValue !== null && selectedValue !== undefined && String(selectedValue) === val;
    options.push(`<option value="${esc(val)}" ${isSel ? 'selected' : ''}>${esc(item[labelKey])}</option>`);
  }
  if (selectedValue && !items.some((i) => String(i[valueKey]) === String(selectedValue))) {
    options.push(`<option value="${esc(selectedValue)}" selected>${esc(selectedValue)}</option>`);
  }
  sel.innerHTML = options.join('');
}

async function loadAdminSettings() {
  try {
    const { settings } = await api('/api/admin/settings');
    $('#set-appTitle').value = settings.appTitle || '';
    $('#set-guestPasscode').value = settings.guestPasscode || '';
    $('#set-adminPin').value = '';
    $('#set-autoApprove').checked = Boolean(settings.autoApprove);
    $('#set-demoMode').checked = Boolean(settings.demoMode);

    $('#set-plexUrl').value = settings.plexUrl || '';
    $('#set-plexToken').value = settings.plexToken || '';
    $('#set-radarrUrl').value = settings.radarrUrl || '';
    $('#set-radarrApiKey').value = settings.radarrApiKey || '';
    $('#set-sonarrUrl').value = settings.sonarrUrl || '';
    $('#set-sonarrApiKey').value = settings.sonarrApiKey || '';

    populateSelect($('#set-radarrRootFolder'), [], settings.radarrRootFolder, 'path', 'path');
    populateSelect($('#set-radarrQualityProfileId'), [], settings.radarrQualityProfileId, 'id', 'name');
    populateSelect($('#set-sonarrRootFolder'), [], settings.sonarrRootFolder, 'path', 'path');
    populateSelect($('#set-sonarrQualityProfileId'), [], settings.sonarrQualityProfileId, 'id', 'name');

    // Load Arr dropdown options in background if configured
    if (settings.radarrUrl || settings.sonarrUrl) {
      api('/api/admin/arr-options')
        .then((opts) => {
          if (opts.radarr?.rootFolders?.length) {
            populateSelect($('#set-radarrRootFolder'), opts.radarr.rootFolders, settings.radarrRootFolder, 'path', 'path');
            populateSelect($('#set-radarrQualityProfileId'), opts.radarr.qualityProfiles, settings.radarrQualityProfileId, 'id', 'name');
          }
          if (opts.sonarr?.rootFolders?.length) {
            populateSelect($('#set-sonarrRootFolder'), opts.sonarr.rootFolders, settings.sonarrRootFolder, 'path', 'path');
            populateSelect($('#set-sonarrQualityProfileId'), opts.sonarr.qualityProfiles, settings.sonarrQualityProfileId, 'id', 'name');
          }
        })
        .catch(() => {});
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function testService(service) {
  const resultEl = $(`#test-${service}-result`);
  resultEl.classList.remove('hidden', 'ok', 'err');
  resultEl.textContent = 'Testing connection...';

  const body =
    service === 'plex'
      ? { url: $('#set-plexUrl').value.trim(), token: $('#set-plexToken').value.trim() }
      : service === 'radarr'
        ? { url: $('#set-radarrUrl').value.trim(), apiKey: $('#set-radarrApiKey').value.trim() }
        : { url: $('#set-sonarrUrl').value.trim(), apiKey: $('#set-sonarrApiKey').value.trim() };

  try {
    const res = await api(`/api/admin/test/${service}`, { method: 'POST', body });
    resultEl.classList.add('ok');
    if (service === 'plex') {
      const libs = (res.sections || []).map((s) => s.title).join(', ') || 'none';
      resultEl.textContent = `Connected to ${res.serverName} (v${res.version}) • Libraries: ${libs}`;
    } else {
      resultEl.textContent = `Connected to ${res.appName} v${res.version} • Loaded ${res.rootFolders.length} root folder(s) & ${res.qualityProfiles.length} quality profile(s).`;
      if (service === 'radarr') {
        populateSelect($('#set-radarrRootFolder'), res.rootFolders, $('#set-radarrRootFolder').value, 'path', 'path');
        populateSelect($('#set-radarrQualityProfileId'), res.qualityProfiles, $('#set-radarrQualityProfileId').value, 'id', 'name');
      } else {
        populateSelect($('#set-sonarrRootFolder'), res.rootFolders, $('#set-sonarrRootFolder').value, 'path', 'path');
        populateSelect($('#set-sonarrQualityProfileId'), res.qualityProfiles, $('#set-sonarrQualityProfileId').value, 'id', 'name');
      }
    }
  } catch (err) {
    resultEl.classList.add('err');
    resultEl.textContent = err.message;
  }
}

async function saveAdminSettings() {
  const btn = $('#save-settings-btn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    await api('/api/admin/settings', {
      method: 'PUT',
      body: {
        appTitle: $('#set-appTitle').value,
        guestPasscode: $('#set-guestPasscode').value,
        adminPin: $('#set-adminPin').value || undefined,
        autoApprove: $('#set-autoApprove').checked,
        demoMode: $('#set-demoMode').checked,
        plexUrl: $('#set-plexUrl').value,
        plexToken: $('#set-plexToken').value,
        radarrUrl: $('#set-radarrUrl').value,
        radarrApiKey: $('#set-radarrApiKey').value,
        radarrRootFolder: $('#set-radarrRootFolder').value,
        radarrQualityProfileId: $('#set-radarrQualityProfileId').value || null,
        sonarrUrl: $('#set-sonarrUrl').value,
        sonarrApiKey: $('#set-sonarrApiKey').value,
        sonarrRootFolder: $('#set-sonarrRootFolder').value,
        sonarrQualityProfileId: $('#set-sonarrQualityProfileId').value || null,
      },
    });
    toast('Settings saved!', 'success');
    state.library = null;
    await loadBootstrap();
    await loadAdminSettings();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Settings';
  }
}

// ---------- Event Wiring ----------

function initEvents() {
  // Tabs
  $$('.tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('#brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    switchTab('discover');
  });

  // Guest gate
  $('#guest-gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#guest-gate-error');
    errEl.classList.add('hidden');
    try {
      await api('/api/auth/guest', {
        method: 'POST',
        body: { passcode: $('#guest-passcode-input').value },
      });
      $('#guest-passcode-input').value = '';
      await loadBootstrap();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  $('#gate-admin-btn').addEventListener('click', () => openModal('#admin-modal'));

  // Guest name chip
  $('#guest-name-chip').addEventListener('click', () => {
    const next = window.prompt('Update your display name for requests:', state.guestName);
    if (next !== null) setGuestName(next);
  });

  // Admin button (login or logout)
  $('#admin-toggle-btn').addEventListener('click', async () => {
    if (state.bootstrap?.auth?.isAdmin) {
      if (window.confirm('Lock Admin mode?')) {
        await api('/api/auth/logout', { method: 'POST', body: {} });
        toast('Admin mode locked');
        if (state.activeTab === 'settings') switchTab('discover');
        await loadBootstrap();
        if (state.activeTab === 'requests') loadRequests();
      }
    } else {
      $('#admin-pin-input').value = '';
      $('#admin-login-error').classList.add('hidden');
      openModal('#admin-modal');
      setTimeout(() => $('#admin-pin-input').focus(), 50);
    }
  });

  // Admin PIN submit
  $('#admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#admin-login-error');
    errEl.classList.add('hidden');
    try {
      await api('/api/auth/admin', {
        method: 'POST',
        body: { pin: $('#admin-pin-input').value },
      });
      closeAllModals();
      toast('Admin mode unlocked', 'success');
      await loadBootstrap();
      if (state.activeTab === 'requests') loadRequests();
      if (state._openSettingsAfterLogin) {
        state._openSettingsAfterLogin = false;
        switchTab('settings');
      }
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Setup banner actions
  $('#banner-setup-btn').addEventListener('click', () => {
    if (state.bootstrap?.auth?.isAdmin) {
      switchTab('settings');
    } else {
      state._openSettingsAfterLogin = true;
      $('#admin-pin-input').value = '';
      $('#admin-login-error').classList.add('hidden');
      openModal('#admin-modal');
      setTimeout(() => $('#admin-pin-input').focus(), 50);
    }
  });

  $('#banner-demo-btn').addEventListener('click', async () => {
    try {
      await api('/api/demo/enable', { method: 'POST', body: {} });
      toast('Demo Mode enabled! Try searching or browsing On Plex.', 'success');
      await loadBootstrap();
      runSearch('');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Search form & debounced typing
  $('#search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchTimer);
    runSearch($('#search-input').value);
  });

  $('#search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const val = e.target.value;
    searchTimer = setTimeout(() => runSearch(val), 320);
  });

  $('#search-type-filter').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.searchType = btn.dataset.type;
    $$('#search-type-filter .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    runSearch($('#search-input').value);
  });

  // Search grid clicks
  $('#search-results').addEventListener('click', (e) => {
    const reqBtn = e.target.closest('[data-action="open-request"]');
    if (reqBtn) {
      const item = state.searchResults[Number(reqBtn.dataset.idx)];
      if (item) openRequestModal(item);
      return;
    }
    const upBtn = e.target.closest('[data-action="upvote-search"]');
    if (upBtn) {
      handleUpvote(Number(upBtn.dataset.reqId));
    }
  });

  // Season chips in request modal
  $('#seasons-all-btn').addEventListener('click', () => {
    const item = state.modalItem;
    if (!item) return;
    const statuses = getModalSeasonStatuses(item);
    const missing = getModalMissingSeasons(item);
    const hasExisting = statuses.some((s) => s.status !== 'missing');
    if (hasExisting) {
      state.modalSeasonsMode = 'custom';
      state.modalSelectedSeasons = new Set(missing);
    } else {
      state.modalSeasonsMode = 'all';
      state.modalSelectedSeasons = new Set(missing);
    }
    renderSeasonChips(item);
  });

  $('#seasons-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.season-chip');
    if (!chip || chip.disabled) return;
    const item = state.modalItem;
    if (!item) return;
    const num = Number(chip.dataset.season);
    const statuses = getModalSeasonStatuses(item);
    const hasExisting = statuses.some((s) => s.status !== 'missing');

    if (!hasExisting && state.modalSeasonsMode === 'all') {
      state.modalSeasonsMode = 'custom';
      state.modalSelectedSeasons = new Set([num]);
    } else {
      if (state.modalSelectedSeasons.has(num)) state.modalSelectedSeasons.delete(num);
      else state.modalSelectedSeasons.add(num);
      if (state.modalSelectedSeasons.size === 0) {
        if (hasExisting) {
          state.modalSelectedSeasons = new Set(getModalMissingSeasons(item));
        } else {
          state.modalSeasonsMode = 'all';
        }
      }
    }
    renderSeasonChips(item);
  });

  // Request modal submit
  $('#request-submit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const item = state.modalItem;
    if (!item) return;

    const name = $('#req-name-input').value.trim();
    const note = $('#req-note-input').value.trim();
    const errEl = $('#req-modal-error');
    errEl.classList.add('hidden');

    if (!name) {
      errEl.textContent = 'Please enter your name.';
      errEl.classList.remove('hidden');
      return;
    }

    let seasons = 'all';
    if (item.mediaType === 'tv') {
      const statuses = getModalSeasonStatuses(item);
      const hasExisting = statuses.some((s) => s.status !== 'missing');
      if (hasExisting || state.modalSeasonsMode === 'custom') {
        const picked = Array.from(state.modalSelectedSeasons).sort((a, b) => a - b);
        if (picked.length === 0) {
          errEl.textContent = 'Select at least one season to request.';
          errEl.classList.remove('hidden');
          return;
        }
        seasons = picked;
      }
    }

    setGuestName(name);
    const submitBtn = $('#req-submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';

    try {
      const res = await api('/api/requests', {
        method: 'POST',
        body: {
          mediaType: item.mediaType,
          externalId: item.externalId,
          imdbId: item.imdbId,
          title: item.title,
          year: item.year,
          overview: item.overview,
          posterUrl: item.posterUrl,
          seasons,
          requestedBy: name,
          note,
          releaseStatus: item.releaseStatus || '',
          releaseDate: item.releaseDate || '',
          digitalRelease: item.digitalRelease || '',
        },
      });
      closeAllModals();
      if (res.autoApproved) {
        toast(res.message || `Added "${item.title}"!`, 'success');
      } else if (res.warning) {
        toast(res.warning, 'info');
      } else if (res.upvoted) {
        toast(`Upvoted existing request for "${item.title}"!`, 'success');
      } else {
        toast(`Requested "${item.title}"!`, 'success');
      }
      await loadBootstrap();
      runSearch(state.searchQuery);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit Request';
    }
  });

  // Library controls
  $('#library-refresh-btn').addEventListener('click', () => loadLibrary(true));
  $('#library-sections').addEventListener('click', (e) => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    state.librarySection = pill.dataset.section;
    renderLibrarySections();
    renderLibraryGrid();
  });
  $('#library-filter-input').addEventListener('input', (e) => {
    state.libraryFilter = e.target.value;
    renderLibraryGrid();
  });
  $('#library-sort-select').addEventListener('change', (e) => {
    state.librarySort = e.target.value;
    renderLibraryGrid();
  });

  const handleLibraryCardActivate = (card) => {
    if (!card) return;
    const key = card.dataset.ratingKey;
    const item = (state.library?.items || []).find((i) => String(i.ratingKey) === String(key));
    if (item) openLibraryDetails(item);
  };

  $('#library-grid').addEventListener('click', (e) => {
    handleLibraryCardActivate(e.target.closest('.media-card.clickable'));
  });
  $('#library-grid').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('.media-card.clickable');
      if (card) {
        e.preventDefault();
        handleLibraryCardActivate(card);
      }
    }
  });

  $('#details-tv-actions').addEventListener('click', (e) => {
    const reqBtn = e.target.closest('[data-action="details-request-missing"]');
    if (reqBtn && state.detailsEnrichedTv) {
      closeAllModals();
      openRequestModal(state.detailsEnrichedTv);
      return;
    }
    const upBtn = e.target.closest('[data-action="details-upvote"]');
    if (upBtn) {
      handleUpvote(Number(upBtn.dataset.reqId)).then(() => {
        if (state.detailsItem) openLibraryDetails(state.detailsItem);
      });
    }
  });

  // Downloads controls
  $('#downloads-refresh-btn').addEventListener('click', () => loadDownloads({ silent: false }));
  $('#downloads-type-filter').addEventListener('click', (e) => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    state.downloadsFilter = pill.dataset.type;
    $$('#downloads-type-filter .filter-pill').forEach((b) => b.classList.toggle('active', b === pill));
    renderDownloads();
  });

  // Requests queue controls
  $('#request-status-tabs').addEventListener('click', (e) => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    state.requestStatusFilter = pill.dataset.status;
    $$('#request-status-tabs .filter-pill').forEach((b) => b.classList.toggle('active', b === pill));
    loadRequests();
  });

  $('#sync-now-btn').addEventListener('click', async () => {
    const btn = $('#sync-now-btn');
    btn.disabled = true;
    btn.textContent = 'Syncing...';
    try {
      const res = await api('/api/admin/sync', { method: 'POST', body: {} });
      toast(
        `Synced! ${res.updatedCount} request${res.updatedCount === 1 ? '' : 's'} updated (${res.plexCount} on Plex).`,
        'success'
      );
      await Promise.all([loadRequests(), loadBootstrap()]);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sync with Plex';
    }
  });

  $('#requests-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = Number(btn.dataset.id);

    if (action === 'upvote-req') {
      handleUpvote(id);
    } else if (action === 'quick-approve') {
      handleQuickApprove(id, btn);
    } else if (action === 'approve-options') {
      openApproveOptionsModal(id);
    } else if (action === 'deny-req') {
      const reason = window.prompt('Optional reason for denying this request (leave blank for none):');
      if (reason === null) return;
      try {
        await api(`/api/requests/${id}/deny`, { method: 'POST', body: { adminNote: reason } });
        toast('Request denied');
        await Promise.all([loadRequests(), loadBootstrap()]);
      } catch (err) {
        toast(err.message, 'error');
      }
    } else if (action === 'delete-req') {
      if (!window.confirm('Permanently delete this request from the queue?')) return;
      try {
        await api(`/api/requests/${id}`, { method: 'DELETE' });
        toast('Request deleted');
        await Promise.all([loadRequests(), loadBootstrap()]);
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  // Approve options modal submit
  $('#approve-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const req = state.approveTarget;
    if (!req) return;
    const btn = $('#approve-confirm-btn');
    const errEl = $('#approve-error');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Sending...';

    try {
      const res = await api(`/api/requests/${req.id}/approve`, {
        method: 'POST',
        body: {
          rootFolderPath: $('#approve-root-folder').value || undefined,
          qualityProfileId: $('#approve-quality-profile').value || undefined,
          adminNote: $('#approve-admin-note').value.trim(),
        },
      });
      closeAllModals();
      toast(res.message || 'Approved!', 'success');
      await Promise.all([loadRequests(), loadBootstrap()]);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Approve & Send';
    }
  });

  // Settings actions
  $('#save-settings-btn').addEventListener('click', saveAdminSettings);
  $('#test-plex-btn').addEventListener('click', () => testService('plex'));
  $('#test-radarr-btn').addEventListener('click', () => testService('radarr'));
  $('#test-sonarr-btn').addEventListener('click', () => testService('sonarr'));

  // Modal close handlers
  $$('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeAllModals));
  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeAllModals();
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllModals();
  });
}

initEvents();
loadBootstrap().catch((err) => toast(err.message, 'error'));

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

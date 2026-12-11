import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.js';
import { invalidateAllCaches } from '../src/services/sync.js';

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function extractCookies(res) {
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookie.map((c) => c.split(';')[0]).join('; ');
}

test('full Plex + Radarr + Sonarr request lifecycle', async () => {
  invalidateAllCaches();

  const addedMovies = [];
  const addedSeries = [];
  let plexHasParasite = false;

  // Mock Plex Server
  const mockPlex = await startMockServer((req, res) => {
    assert.equal(req.headers['x-plex-token'], 'plex-secret-token');
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ MediaContainer: { friendlyName: 'Home Plex', version: '1.40.2' } }));
    }
    if (url.pathname === '/library/sections') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          MediaContainer: {
            Directory: [
              { key: '1', title: 'Movies', type: 'movie' },
              { key: '2', title: 'TV Shows', type: 'show' },
            ],
          },
        })
      );
    }
    if (url.pathname === '/library/sections/1/all') {
      const movies = [
        {
          ratingKey: '101',
          title: 'Dune: Part Two',
          year: 2024,
          thumb: '/library/metadata/101/thumb/1',
          addedAt: 1710000000,
          Guid: [{ id: 'tmdb://693134' }, { id: 'imdb://tt15239678' }],
        },
      ];
      if (plexHasParasite) {
        movies.push({
          ratingKey: '102',
          title: 'Parasite',
          year: 2019,
          thumb: '/library/metadata/102/thumb/1',
          addedAt: 1710005000,
          Guid: [{ id: 'tmdb://496243' }],
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ MediaContainer: { Metadata: movies } }));
    }
    if (url.pathname === '/library/sections/2/all') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ MediaContainer: { Metadata: [] } }));
    }
    if (url.pathname === '/photo/:/transcode' || url.pathname.startsWith('/library/metadata/')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(Buffer.from([137, 80, 78, 71]));
    }
    res.writeHead(404);
    res.end();
  });

  // Mock Radarr Server
  const mockRadarr = await startMockServer(async (req, res) => {
    assert.equal(req.headers['x-api-key'], 'radarr-secret-key');
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/api/v3/system/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ appName: 'Radarr', version: '5.6.0' }));
    }
    if (url.pathname === '/api/v3/qualityprofile') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 4, name: 'HD-1080p' }]));
    }
    if (url.pathname === '/api/v3/rootfolder') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 1, path: '/movies', freeSpace: 500000000 }]));
    }
    if (url.pathname === '/api/v3/movie/lookup') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify([
          {
            tmdbId: 693134,
            imdbId: 'tt15239678',
            title: 'Dune: Part Two',
            year: 2024,
            overview: 'Paul Atreides unites with the Fremen.',
            remotePoster: 'https://example.com/dune.jpg',
          },
          {
            tmdbId: 496243,
            imdbId: 'tt6751668',
            title: 'Parasite',
            year: 2019,
            overview: 'A Korean thriller.',
            remotePoster: 'https://example.com/parasite.jpg',
          },
        ])
      );
    }
    if (url.pathname === '/api/v3/movie/lookup/tmdb') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          tmdbId: Number(url.searchParams.get('tmdbId')),
          title: 'Parasite',
          titleSlug: 'parasite-496243',
          year: 2019,
          images: [],
        })
      );
    }
    if (url.pathname === '/api/v3/movie' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(addedMovies));
    }
    if (url.pathname === '/api/v3/movie' && req.method === 'POST') {
      const body = await readBody(req);
      const created = { ...body, id: 77, hasFile: false };
      addedMovies.push(created);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(created));
    }
    res.writeHead(404);
    res.end();
  });

  // Mock Sonarr Server
  const mockSonarr = await startMockServer(async (req, res) => {
    assert.equal(req.headers['x-api-key'], 'sonarr-secret-key');
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/api/v3/system/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ appName: 'Sonarr', version: '4.0.5' }));
    }
    if (url.pathname === '/api/v3/qualityprofile') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 7, name: 'WEB-1080p' }]));
    }
    if (url.pathname === '/api/v3/rootfolder') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 2, path: '/tv', freeSpace: 500000000 }]));
    }
    if (url.pathname === '/api/v3/series/lookup') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify([
          {
            tvdbId: 403294,
            imdbId: 'tt14452776',
            title: 'The Bear',
            titleSlug: 'the-bear',
            year: 2022,
            overview: 'Chef in Chicago.',
            seasons: [
              { seasonNumber: 0, monitored: false },
              { seasonNumber: 1, monitored: true },
              { seasonNumber: 2, monitored: true },
            ],
            remotePoster: 'https://example.com/bear.jpg',
          },
        ])
      );
    }
    if (url.pathname === '/api/v3/series' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(addedSeries));
    }
    if (url.pathname === '/api/v3/series' && req.method === 'POST') {
      const body = await readBody(req);
      const created = { ...body, id: 88, statistics: { episodeFileCount: 0 } };
      addedSeries.push(created);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(created));
    }
    res.writeHead(404);
    res.end();
  });

  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    sessionSecret: 'test-session-secret',
    demoMode: false,
    defaults: {
      appTitle: 'TestPlex',
      adminPin: '9876',
      guestPasscode: 'popcorn',
      autoApprove: false,
      plexUrl: mockPlex.url,
      plexToken: 'plex-secret-token',
      radarrUrl: mockRadarr.url,
      radarrApiKey: 'radarr-secret-key',
      radarrRootFolder: '',
      radarrQualityProfileId: null,
      sonarrUrl: mockSonarr.url,
      sonarrApiKey: 'sonarr-secret-key',
      sonarrRootFolder: '',
      sonarrQualityProfileId: null,
    },
  });

  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Health check works without auth
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);

    // 2. Guest passcode gate blocks search until unlocked
    const blocked = await fetch(`${base}/api/search?q=dune`);
    assert.equal(blocked.status, 401);

    const badPass = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'wrong' }),
    });
    assert.equal(badPass.status, 401);

    const goodPass = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'popcorn' }),
    });
    assert.equal(goodPass.status, 200);
    const guestCookie = extractCookies(goodPass);

    // 3. Unified search overlays Plex availability correctly
    const searchRes = await fetch(`${base}/api/search?q=test&type=all`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(searchRes.status, 200);
    const searchData = await searchRes.json();
    const dune = searchData.results.find((r) => r.title === 'Dune: Part Two');
    const parasite = searchData.results.find((r) => r.title === 'Parasite');
    const bear = searchData.results.find((r) => r.title === 'The Bear');
    assert.equal(dune.availability.state, 'on_plex');
    assert.equal(parasite.availability.state, 'none');
    assert.equal(bear.availability.state, 'none');

    // 4. Plex Library & thumb proxy security check
    const libRes = await fetch(`${base}/api/library`, { headers: { Cookie: guestCookie } });
    assert.equal(libRes.status, 200);
    const libData = await libRes.json();
    assert.equal(libData.source, 'plex');
    assert.equal(libData.items.length, 1);
    assert.ok(libData.items[0].posterUrl.startsWith('/api/plex/thumb?path='));
    assert.ok(!JSON.stringify(libData).includes('plex-secret-token'));

    const thumbOk = await fetch(`${base}${libData.items[0].posterUrl}`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(thumbOk.status, 200);

    const thumbBlocked = await fetch(`${base}/api/plex/thumb?path=http://evil.local/x`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(thumbBlocked.status, 400);

    // 5. Submit movie & TV requests + deduplication/upvoting
    const createMovie = await fetch(`${base}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({
        mediaType: 'movie',
        externalId: '496243',
        title: 'Parasite',
        year: 2019,
        requestedBy: 'Alice',
        note: 'Movie night!',
      }),
    });
    assert.equal(createMovie.status, 201);
    const movieReq = (await createMovie.json()).request;
    assert.equal(movieReq.votes, 1);

    // Second person requesting same movie auto-upvotes instead of duplicating
    const dupMovie = await fetch(`${base}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({
        mediaType: 'movie',
        externalId: '496243',
        title: 'Parasite',
        year: 2019,
        requestedBy: 'Bob',
      }),
    });
    assert.equal(dupMovie.status, 200);
    const dupData = await dupMovie.json();
    assert.equal(dupData.upvoted, true);
    assert.equal(dupData.request.votes, 2);

    const createTv = await fetch(`${base}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({
        mediaType: 'tv',
        externalId: '403294',
        title: 'The Bear',
        year: 2022,
        seasons: [1],
        requestedBy: 'Alice',
      }),
    });
    assert.equal(createTv.status, 201);
    const tvReq = (await createTv.json()).request;

    // 6. Admin protection & unlock
    const unauthApprove = await fetch(`${base}/api/requests/${movieReq.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: '{}',
    });
    assert.equal(unauthApprove.status, 403);

    const adminLogin = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ pin: '9876' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = `${guestCookie}; ${extractCookies(adminLogin)}`;

    // 7. Approve movie -> dispatches to Radarr
    const approveMovie = await fetch(`${base}/api/requests/${movieReq.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    assert.equal(approveMovie.status, 200);
    const approveMovieData = await approveMovie.json();
    assert.equal(approveMovieData.request.status, 'approved');
    assert.equal(addedMovies.length, 1);
    assert.equal(addedMovies[0].tmdbId, 496243);
    assert.equal(addedMovies[0].addOptions.searchForMovie, true);
    assert.equal(addedMovies[0].rootFolderPath, '/movies');
    assert.equal(addedMovies[0].qualityProfileId, 4);

    // 8. Approve TV show -> dispatches to Sonarr with only Season 1 monitored
    const approveTv = await fetch(`${base}/api/requests/${tvReq.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    assert.equal(approveTv.status, 200);
    assert.equal(addedSeries.length, 1);
    assert.equal(addedSeries[0].tvdbId, 403294);
    assert.equal(addedSeries[0].addOptions.searchForMissingEpisodes, true);
    const s1 = addedSeries[0].seasons.find((s) => s.seasonNumber === 1);
    const s2 = addedSeries[0].seasons.find((s) => s.seasonNumber === 2);
    assert.equal(s1.monitored, true);
    assert.equal(s2.monitored, false);

    // 9. Sync with Plex automatically flips Parasite to "available" once it appears on Plex
    plexHasParasite = true;
    const syncRes = await fetch(`${base}/api/admin/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: '{}',
    });
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.equal(syncData.updatedCount, 1);

    const listAfter = await fetch(`${base}/api/requests`, { headers: { Cookie: adminCookie } });
    const reqsAfter = (await listAfter.json()).requests;
    assert.equal(reqsAfter.find((r) => r.id === movieReq.id).status, 'available');

    // 10. Settings masks secrets and preserves them when saving masked values back
    const getSet = await fetch(`${base}/api/admin/settings`, { headers: { Cookie: adminCookie } });
    const setJson = (await getSet.json()).settings;
    assert.ok(setJson.plexToken.includes('•'));
    assert.ok(!setJson.plexToken.includes('plex-secret'));

    const putSet = await fetch(`${base}/api/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ appTitle: 'My Plex', plexToken: setJson.plexToken }),
    });
    assert.equal(putSet.status, 200);
    assert.equal(app.store.getSettings().plexToken, 'plex-secret-token');
    assert.equal(app.store.getSettings().appTitle, 'My Plex');
  } finally {
    await app.close();
    await mockPlex.close();
    await mockRadarr.close();
    await mockSonarr.close();
  }
});

test('partial TV show seasons: have Season 1 on Plex/Sonarr, request & monitor Season 2', async () => {
  invalidateAllCaches();

  let plexHasSeason2 = false;
  const commands = [];
  let sonarrSeries = {
    id: 55,
    tvdbId: 371980,
    imdbId: 'tt11280740',
    title: 'Severance',
    year: 2022,
    monitored: true,
    seasons: [
      { seasonNumber: 0, monitored: false, statistics: { episodeFileCount: 0, totalEpisodeCount: 0 } },
      { seasonNumber: 1, monitored: true, statistics: { episodeFileCount: 9, totalEpisodeCount: 9 } },
      { seasonNumber: 2, monitored: false, statistics: { episodeFileCount: 0, totalEpisodeCount: 10 } },
    ],
    statistics: { seasonCount: 2, episodeFileCount: 9, totalEpisodeCount: 19 },
  };

  const mockPlex = await startMockServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/library/sections') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({ MediaContainer: { Directory: [{ key: '2', title: 'TV Shows', type: 'show' }] } })
      );
    }
    if (url.pathname === '/library/sections/2/all' && url.searchParams.get('type') === '3') {
      const seasons = [{ parentRatingKey: '501', index: 1, leafCount: 9 }];
      if (plexHasSeason2) seasons.push({ parentRatingKey: '501', index: 2, leafCount: 10 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ MediaContainer: { Metadata: seasons } }));
    }
    if (url.pathname === '/library/sections/2/all') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          MediaContainer: {
            Metadata: [
              {
                ratingKey: '501',
                title: 'Severance',
                year: 2022,
                childCount: plexHasSeason2 ? 2 : 1,
                leafCount: plexHasSeason2 ? 19 : 9,
                Guid: [{ id: 'tvdb://371980' }],
              },
            ],
          },
        })
      );
    }
    res.writeHead(404);
    res.end();
  });

  const mockSonarr = await startMockServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/v3/series/lookup') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([sonarrSeries]));
    }
    if (url.pathname === '/api/v3/series' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([sonarrSeries]));
    }
    if (url.pathname === '/api/v3/series/55' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(sonarrSeries));
    }
    if (url.pathname === '/api/v3/series/55' && req.method === 'PUT') {
      sonarrSeries = await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(sonarrSeries));
    }
    if (url.pathname === '/api/v3/command' && req.method === 'POST') {
      const cmd = await readBody(req);
      commands.push(cmd);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 1, ...cmd }));
    }
    res.writeHead(404);
    res.end();
  });

  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    sessionSecret: 'test-secret-2',
    demoMode: false,
    defaults: {
      appTitle: 'TestPlex',
      adminPin: '1234',
      guestPasscode: '',
      autoApprove: false,
      plexUrl: mockPlex.url,
      plexToken: 'tok',
      radarrUrl: '',
      radarrApiKey: '',
      radarrRootFolder: '',
      radarrQualityProfileId: null,
      sonarrUrl: mockSonarr.url,
      sonarrApiKey: 'skey',
      sonarrRootFolder: '',
      sonarrQualityProfileId: null,
    },
  });

  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Search shows Severance as partial: S1 on Plex, S2 missing
    const searchRes = await fetch(`${base}/api/search?q=severance&type=tv`);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.results.length, 1);
    const sev = searchJson.results[0];
    assert.equal(sev.availability.state, 'partial');
    assert.deepEqual(sev.missingSeasons, [2]);
    assert.deepEqual(
      sev.seasonStatuses.map((s) => [s.seasonNumber, s.status]),
      [
        [1, 'on_plex'],
        [2, 'missing'],
      ]
    );

    // 1b. On Plex details endpoint returns the same per-season breakdown for requesting S2
    const tvDetRes = await fetch(`${base}/api/library/tv-details?tvdbId=371980&title=Severance&year=2022`);
    assert.equal(tvDetRes.status, 200);
    const tvDet = await tvDetRes.json();
    assert.equal(tvDet.canRequest, true);
    assert.deepEqual(tvDet.item.missingSeasons, [2]);
    assert.deepEqual(
      tvDet.item.seasonStatuses.map((s) => [s.seasonNumber, s.status]),
      [
        [1, 'on_plex'],
        [2, 'missing'],
      ]
    );

    // 2. Guest requests Season 2
    const reqRes = await fetch(`${base}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaType: 'tv',
        externalId: '371980',
        title: 'Severance',
        year: 2022,
        seasons: [2],
        requestedBy: 'Sam',
      }),
    });
    assert.equal(reqRes.status, 201);
    const reqObj = (await reqRes.json()).request;
    assert.deepEqual(reqObj.seasons, [2]);

    // Search now sees S1 on Plex and S2 requested (no missing seasons left)
    const searchAfterReq = await (await fetch(`${base}/api/search?q=severance&type=tv`)).json();
    assert.equal(searchAfterReq.results[0].availability.state, 'requested');
    assert.deepEqual(searchAfterReq.results[0].missingSeasons, []);

    // 3. Admin approves Season 2 -> updates existing Sonarr series & runs SeasonSearch for S2
    const login = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '1234' }),
    });
    const adminCookie = extractCookies(login);

    const approve = await fetch(`${base}/api/requests/${reqObj.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: '{}',
    });
    assert.equal(approve.status, 200);
    const approveJson = await approve.json();
    assert.equal(approveJson.request.status, 'approved');
    assert.match(approveJson.message, /Season 2/);

    // Verify Sonarr now monitors BOTH S1 and S2, and ran SeasonSearch for S2
    assert.equal(sonarrSeries.seasons.find((s) => s.seasonNumber === 1).monitored, true);
    assert.equal(sonarrSeries.seasons.find((s) => s.seasonNumber === 2).monitored, true);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].name, 'SeasonSearch');
    assert.equal(commands[0].seriesId, 55);
    assert.equal(commands[0].seasonNumber, 2);

    // 4. Sync while only S1 is on Plex keeps S2 as "approved" (not falsely "available")
    const sync1 = await (
      await fetch(`${base}/api/admin/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: '{}',
      })
    ).json();
    assert.equal(sync1.updatedCount, 0);

    // 5. Once S2 arrives on Plex, Sync marks S2 request as "available"
    plexHasSeason2 = true;
    const sync2 = await (
      await fetch(`${base}/api/admin/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: '{}',
      })
    ).json();
    assert.equal(sync2.updatedCount, 1);
    const finalList = await (await fetch(`${base}/api/requests`)).json();
    assert.equal(finalList.requests[0].status, 'available');
  } finally {
    await app.close();
    await mockPlex.close();
    await mockSonarr.close();
  }
});

test('active downloads merges Radarr & Sonarr queues and collapses Sonarr season packs', async () => {
  invalidateAllCaches();

  const mockRadarr = await startMockServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/v3/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          records: [
            {
              id: 10,
              title: 'Parasite.2019.1080p.BluRay',
              movie: { title: 'Parasite', year: 2019, remotePoster: 'https://example.com/p.jpg' },
              quality: { quality: { name: 'Bluray-1080p' } },
              size: 1000,
              sizeleft: 250,
              status: 'downloading',
              trackedDownloadState: 'downloading',
              timeleft: '00:08:30',
            },
          ],
        })
      );
    }
    res.writeHead(404);
    res.end();
  });

  const mockSonarr = await startMockServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/v3/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          records: [
            {
              id: 21,
              seriesId: 55,
              downloadId: 'pack-abc',
              series: { title: 'Severance', year: 2022 },
              episode: { seasonNumber: 2, episodeNumber: 1, title: 'Hello, Ms. Cobel' },
              quality: { quality: { name: 'WEBDL-1080p' } },
              size: 2000,
              sizeleft: 1000,
              status: 'downloading',
              trackedDownloadState: 'downloading',
              timeleft: '00:15:00',
            },
            {
              id: 22,
              seriesId: 55,
              downloadId: 'pack-abc',
              series: { title: 'Severance', year: 2022 },
              episode: { seasonNumber: 2, episodeNumber: 2, title: 'Goodbye, Mrs. Selvig' },
              quality: { quality: { name: 'WEBDL-1080p' } },
              size: 2000,
              sizeleft: 1000,
              status: 'downloading',
              trackedDownloadState: 'downloading',
              timeleft: '00:15:00',
            },
          ],
        })
      );
    }
    res.writeHead(404);
    res.end();
  });

  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    sessionSecret: 'test-secret-3',
    demoMode: false,
    defaults: {
      appTitle: 'TestPlex',
      adminPin: '1234',
      guestPasscode: '',
      autoApprove: false,
      plexUrl: '',
      plexToken: '',
      radarrUrl: mockRadarr.url,
      radarrApiKey: 'rkey',
      radarrRootFolder: '',
      radarrQualityProfileId: null,
      sonarrUrl: mockSonarr.url,
      sonarrApiKey: 'skey',
      sonarrRootFolder: '',
      sonarrQualityProfileId: null,
    },
  });

  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const res = await fetch(`${base}/api/downloads`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.items.length, 2);

    const movieDl = data.items.find((i) => i.mediaType === 'movie');
    const tvDl = data.items.find((i) => i.mediaType === 'tv');
    assert.equal(movieDl.title, 'Parasite');
    assert.equal(movieDl.progress, 75);
    assert.equal(movieDl.quality, 'Bluray-1080p');

    assert.equal(tvDl.title, 'Severance');
    assert.equal(tvDl.progress, 50);
    assert.equal(tvDl.subtitle, 'Season 2 (2 episodes)');
  } finally {
    await app.close();
    await mockRadarr.close();
    await mockSonarr.close();
  }
});

test('Cloudflare HTTPS cookies, security headers, and auth rate limiting', async () => {
  const { resetRateLimits } = await import('../src/auth.js');
  resetRateLimits();

  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    sessionSecret: 'test-secret-4',
    demoMode: false,
    defaults: {
      appTitle: 'TestPlex',
      adminPin: 'super-secret-pin',
      guestPasscode: '',
      autoApprove: false,
      plexUrl: '',
      plexToken: '',
      radarrUrl: '',
      radarrApiKey: '',
      radarrRootFolder: '',
      radarrQualityProfileId: null,
      sonarrUrl: '',
      sonarrApiKey: '',
      sonarrRootFolder: '',
      sonarrQualityProfileId: null,
    },
  });

  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Security headers + Secure cookie behind Cloudflare HTTPS
    const okLogin = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({ pin: 'super-secret-pin' }),
    });
    assert.equal(okLogin.status, 200);
    assert.equal(okLogin.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(okLogin.headers.get('x-frame-options'), 'DENY');
    const rawCookies = okLogin.headers.getSetCookie();
    assert.ok(rawCookies.some((c) => c.includes('pq_admin=') && c.includes('Secure')));

    // 2. Rate limiting triggers 429 after 8 bad attempts from one IP
    for (let i = 0; i < 8; i++) {
      const bad = await fetch(`${base}/api/auth/admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.42',
        },
        body: JSON.stringify({ pin: 'wrong' }),
      });
      assert.equal(bad.status, 401);
    }

    const blocked = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: JSON.stringify({ pin: 'super-secret-pin' }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);

    // Different IP is still allowed
    const otherIp = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.99',
      },
      body: JSON.stringify({ pin: 'super-secret-pin' }),
    });
    assert.equal(otherIp.status, 200);
  } finally {
    resetRateLimits();
    await app.close();
  }
});

test('movie release status detection (upcoming, in_cinemas, released) and sync backfill', async () => {
  invalidateAllCaches();

  const futureDate = new Date(Date.now() + 90 * 86400000).toISOString();
  const pastDate = new Date(Date.now() - 10 * 86400000).toISOString();
  const oldDate = new Date(Date.now() - 400 * 86400000).toISOString();

  const mockRadarr = await startMockServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/v3/movie/lookup') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify([
          {
            tmdbId: 900001,
            title: 'Hexed',
            year: 2027,
            status: 'announced',
            inCinemas: futureDate,
          },
          {
            tmdbId: 900002,
            title: 'Theater Hit',
            year: 2026,
            status: 'inCinemas',
            inCinemas: pastDate,
            digitalRelease: futureDate,
          },
          {
            tmdbId: 900003,
            title: 'Classic Out Now',
            year: 2024,
            status: 'released',
            digitalRelease: oldDate,
          },
        ])
      );
    }
    if (url.pathname === '/api/v3/movie/lookup/tmdb') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          tmdbId: 900001,
          title: 'Hexed',
          year: 2027,
          status: 'announced',
          inCinemas: futureDate,
        })
      );
    }
    if (url.pathname === '/api/v3/movie') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('[]');
    }
    res.writeHead(404);
    res.end();
  });

  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    sessionSecret: 'test-secret-5',
    demoMode: false,
    defaults: {
      appTitle: 'TestPlex',
      adminPin: '1234',
      guestPasscode: '',
      autoApprove: false,
      plexUrl: '',
      plexToken: '',
      radarrUrl: mockRadarr.url,
      radarrApiKey: 'rkey',
      radarrRootFolder: '',
      radarrQualityProfileId: null,
      sonarrUrl: '',
      sonarrApiKey: '',
      sonarrRootFolder: '',
      sonarrQualityProfileId: null,
    },
  });

  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Search classifies all three release states accurately
    const searchData = await (await fetch(`${base}/api/search?q=hexed&type=movie`)).json();
    const hexed = searchData.results.find((m) => m.title === 'Hexed');
    const theater = searchData.results.find((m) => m.title === 'Theater Hit');
    const released = searchData.results.find((m) => m.title === 'Classic Out Now');

    assert.equal(hexed.releaseStatus, 'upcoming');
    assert.equal(hexed.releaseDate, futureDate.slice(0, 10));
    assert.equal(theater.releaseStatus, 'in_cinemas');
    assert.equal(theater.digitalRelease, futureDate.slice(0, 10));
    assert.equal(released.releaseStatus, 'released');

    // 2. Simulate an older request submitted BEFORE this feature (no releaseStatus yet)
    const reqRes = await fetch(`${base}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaType: 'movie',
        externalId: '900001',
        title: 'Hexed',
        year: 2027,
        requestedBy: 'Friend',
      }),
    });
    assert.equal(reqRes.status, 201);
    const created = (await reqRes.json()).request;
    assert.equal(created.releaseStatus, '');

    // 3. Admin Sync backfills releaseStatus & releaseDate from Radarr!
    const login = await fetch(`${base}/api/auth/admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '1234' }),
    });
    const adminCookie = extractCookies(login);

    const syncRes = await fetch(`${base}/api/admin/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: '{}',
    });
    assert.equal(syncRes.status, 200);

    const afterList = await (await fetch(`${base}/api/requests`)).json();
    const updatedHexed = afterList.requests.find((r) => r.externalId === '900001');
    assert.equal(updatedHexed.releaseStatus, 'upcoming');
    assert.equal(updatedHexed.releaseDate, futureDate.slice(0, 10));
  } finally {
    await app.close();
    await mockRadarr.close();
  }
});

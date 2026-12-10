function makePosterDataUri(title, year, accentA, accentB, tag) {
  const safeTitle = String(title)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const words = safeTitle.split(' ');
  const lines = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length > 14 && current) {
      lines.push(current);
      current = w;
    } else {
      current = (current + ' ' + w).trim();
    }
  }
  if (current) lines.push(current);
  const displayLines = lines.slice(0, 3);
  const tspans = displayLines
    .map((line, i) => `<tspan x="24" dy="${i === 0 ? 0 : 34}">${line}</tspan>`)
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${accentA}"/>
        <stop offset="100%" stop-color="${accentB}"/>
      </linearGradient>
    </defs>
    <rect width="300" height="450" fill="url(#g)"/>
    <circle cx="260" cy="70" r="90" fill="rgba(255,255,255,0.06)"/>
    <circle cx="40" cy="390" r="110" fill="rgba(0,0,0,0.22)"/>
    <rect x="24" y="26" width="84" height="26" rx="13" fill="rgba(0,0,0,0.38)"/>
    <text x="66" y="43" text-anchor="middle" fill="#f3f4f6" font-family="system-ui,sans-serif" font-size="11" font-weight="700" letter-spacing="1">${tag}</text>
    <text x="24" y="310" fill="#ffffff" font-family="system-ui,sans-serif" font-size="28" font-weight="800">${tspans}</text>
    <text x="24" y="424" fill="rgba(255,255,255,0.72)" font-family="system-ui,sans-serif" font-size="16" font-weight="600">${year || ''}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const DEMO_CATALOG = [
  {
    mediaType: 'movie',
    externalId: '693134',
    imdbId: 'tt15239678',
    title: 'Dune: Part Two',
    year: 2024,
    overview: 'Follow the mythic journey of Paul Atreides as he unites with Chani and the Fremen while on a warpath of revenge against the conspirators who destroyed his family.',
    posterUrl: makePosterDataUri('Dune: Part Two', 2024, '#8b4513', '#1c1917', 'MOVIE'),
    runtime: 166,
    rating: 8.3,
    genres: ['Sci-Fi', 'Adventure'],
    onPlex: true,
    plexSection: 'Movies',
    addedAt: Date.now() - 86400000 * 3,
  },
  {
    mediaType: 'movie',
    externalId: '157336',
    imdbId: 'tt0816692',
    title: 'Interstellar',
    year: 2014,
    overview: 'The adventures of a group of explorers who make use of a newly discovered wormhole to surpass the limitations on human space travel.',
    posterUrl: makePosterDataUri('Interstellar', 2014, '#1e3a5f', '#0b1020', 'MOVIE'),
    runtime: 169,
    rating: 8.6,
    genres: ['Sci-Fi', 'Drama'],
    onPlex: true,
    plexSection: 'Movies',
    addedAt: Date.now() - 86400000 * 14,
  },
  {
    mediaType: 'movie',
    externalId: '496243',
    imdbId: 'tt6751668',
    title: 'Parasite',
    year: 2019,
    overview: 'All unemployed, Ki-taek and his family take peculiar interest in the wealthy and glamorous Parks, until they get entangled in an unexpected incident.',
    posterUrl: makePosterDataUri('Parasite', 2019, '#1f3a2e', '#111827', 'MOVIE'),
    runtime: 132,
    rating: 8.5,
    genres: ['Thriller', 'Drama'],
    onPlex: false,
    inArr: false,
  },
  {
    mediaType: 'movie',
    externalId: '872585',
    imdbId: 'tt15398776',
    title: 'Oppenheimer',
    year: 2023,
    overview: 'The story of J. Robert Oppenheimer and his role in the development of the atomic bomb during World War II.',
    posterUrl: makePosterDataUri('Oppenheimer', 2023, '#9a3412', '#18181b', 'MOVIE'),
    runtime: 181,
    rating: 8.2,
    genres: ['Drama', 'History'],
    onPlex: true,
    plexSection: 'Movies',
    addedAt: Date.now() - 86400000 * 8,
  },
  {
    mediaType: 'movie',
    externalId: '545611',
    imdbId: 'tt6710474',
    title: 'Everything Everywhere All at Once',
    year: 2022,
    overview: 'An aging Chinese immigrant is swept up in an insane adventure, where she alone can save the world by exploring other universes.',
    posterUrl: makePosterDataUri('Everything Everywhere', 2022, '#6d28d9', '#1e1b4b', 'MOVIE'),
    runtime: 139,
    rating: 7.9,
    genres: ['Action', 'Sci-Fi', 'Comedy'],
    onPlex: false,
    inArr: true,
    arrHasFile: false,
    arrMonitored: true,
  },
  {
    mediaType: 'movie',
    externalId: '1011985',
    imdbId: 'tt21692408',
    title: 'The Wild Robot',
    year: 2024,
    overview: 'After a shipwreck, an intelligent robot called Roz is stranded on an uninhabited island and learns to adapt to the harsh surroundings.',
    posterUrl: makePosterDataUri('The Wild Robot', 2024, '#0f766e', '#1e293b', 'MOVIE'),
    runtime: 102,
    rating: 8.4,
    genres: ['Animation', 'Family'],
    onPlex: false,
    inArr: false,
  },
  {
    mediaType: 'tv',
    externalId: '371980',
    imdbId: 'tt11280740',
    title: 'Severance',
    year: 2022,
    overview: 'Mark leads a team of office workers whose memories have been surgically divided between their work and personal lives.',
    posterUrl: makePosterDataUri('Severance', 2022, '#0c4a6e', '#090d16', 'TV SHOW'),
    network: 'Apple TV+',
    rating: 8.7,
    genres: ['Sci-Fi', 'Thriller'],
    seasons: [1, 2],
    seasonCount: 2,
    onPlex: true,
    plexAvailableSeasons: [1],
    plexSection: 'TV Shows',
    episodeCount: 9,
    addedAt: Date.now() - 86400000 * 2,
  },
  {
    mediaType: 'tv',
    externalId: '403294',
    imdbId: 'tt14452776',
    title: 'The Bear',
    year: 2022,
    overview: 'A young chef from the fine dining world returns to Chicago to run his family sandwich shop.',
    posterUrl: makePosterDataUri('The Bear', 2022, '#1d4ed8', '#0f172a', 'TV SHOW'),
    network: 'FX',
    rating: 8.6,
    genres: ['Drama', 'Comedy'],
    seasons: [1, 2, 3],
    seasonCount: 3,
    onPlex: false,
    inArr: false,
  },
  {
    mediaType: 'tv',
    externalId: '392256',
    imdbId: 'tt3581920',
    title: 'The Last of Us',
    year: 2023,
    overview: 'Twenty years after modern civilization has been destroyed, Joel is hired to smuggle Ellie out of an oppressive quarantine zone.',
    posterUrl: makePosterDataUri('The Last of Us', 2023, '#3f6212', '#141712', 'TV SHOW'),
    network: 'HBO',
    rating: 8.8,
    genres: ['Drama', 'Sci-Fi'],
    seasons: [1, 2],
    seasonCount: 2,
    onPlex: true,
    plexAvailableSeasons: [1],
    plexSection: 'TV Shows',
    episodeCount: 9,
    addedAt: Date.now() - 86400000 * 11,
  },
  {
    mediaType: 'tv',
    externalId: '412548',
    imdbId: 'tt13623632',
    title: 'Shogun',
    year: 2024,
    overview: 'In Japan in the year 1600, Lord Yoshii Toranaga is fighting for his life as his enemies on the Council of Regents unite against him.',
    posterUrl: makePosterDataUri('Shogun', 2024, '#7f1d1d', '#1c1917', 'TV SHOW'),
    network: 'FX',
    rating: 8.7,
    genres: ['Drama', 'History'],
    seasons: [1],
    seasonCount: 1,
    onPlex: false,
    inArr: false,
  },
  {
    mediaType: 'tv',
    externalId: '393212',
    imdbId: 'tt14688458',
    title: 'Silo',
    year: 2023,
    overview: 'In a ruined and toxic future, thousands live in a giant silo deep underground with strict regulations they believe protect them.',
    posterUrl: makePosterDataUri('Silo', 2023, '#475569', '#0f172a', 'TV SHOW'),
    network: 'Apple TV+',
    rating: 8.1,
    genres: ['Sci-Fi', 'Mystery'],
    seasons: [1, 2],
    seasonCount: 2,
    onPlex: false,
    inArr: false,
  },
  {
    mediaType: 'tv',
    externalId: '379187',
    imdbId: 'tt10986410',
    title: 'Ted Lasso',
    year: 2020,
    overview: 'An American college football coach is hired to coach an English soccer team despite having no experience coaching soccer.',
    posterUrl: makePosterDataUri('Ted Lasso', 2020, '#0369a1', '#1e3a8a', 'TV SHOW'),
    network: 'Apple TV+',
    rating: 8.8,
    genres: ['Comedy', 'Drama'],
    seasons: [1, 2, 3],
    seasonCount: 3,
    onPlex: true,
    plexAvailableSeasons: [1, 2, 3],
    plexSection: 'TV Shows',
    episodeCount: 34,
    addedAt: Date.now() - 86400000 * 25,
  },
];

export function searchDemo(term, type = 'all') {
  const q = String(term || '').trim().toLowerCase();
  return DEMO_CATALOG.filter((item) => {
    if (type !== 'all' && item.mediaType !== type) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.overview.toLowerCase().includes(q) ||
      item.genres.some((g) => g.toLowerCase().includes(q)) ||
      String(item.year || '').includes(q)
    );
  });
}

export function getDemoPlexLibrary() {
  const items = DEMO_CATALOG.filter((i) => i.onPlex).map((i, idx) => ({
    ratingKey: `demo-${idx + 1}`,
    sectionId: i.mediaType === 'movie' ? '1' : '2',
    sectionTitle: i.plexSection,
    mediaType: i.mediaType,
    title: i.title,
    year: i.year,
    summary: i.overview,
    posterUrl: i.posterUrl,
    rating: i.rating,
    contentRating: i.mediaType === 'movie' ? 'PG-13' : 'TV-MA',
    genres: i.genres,
    addedAt: i.addedAt,
    seasonCount: i.plexAvailableSeasons ? i.plexAvailableSeasons.length : (i.seasonCount || null),
    availableSeasons: i.plexAvailableSeasons || [],
    episodeCount: i.episodeCount || null,
    tmdbId: i.mediaType === 'movie' ? i.externalId : '',
    tvdbId: i.mediaType === 'tv' ? i.externalId : '',
    imdbId: i.imdbId,
  }));

  return {
    configured: true,
    demo: true,
    sections: [
      { id: '1', title: 'Movies', type: 'movie' },
      { id: '2', title: 'TV Shows', type: 'tv' },
    ],
    items,
    updatedAt: new Date().toISOString(),
  };
}

export function getDemoDownloads() {
  const movie = DEMO_CATALOG.find((i) => i.title === 'Everything Everywhere All at Once');
  const tv = DEMO_CATALOG.find((i) => i.title === 'Severance');
  return [
    {
      id: 'demo-dl-1',
      source: 'Radarr',
      mediaType: 'movie',
      title: movie.title,
      year: movie.year,
      subtitle: '',
      posterUrl: movie.posterUrl,
      quality: 'Bluray-1080p',
      status: 'downloading',
      trackedState: 'downloading',
      trackedStatus: 'ok',
      size: 8.6 * 1024 ** 3,
      sizeleft: 2.7 * 1024 ** 3,
      progress: 69,
      timeleft: '00:11:42',
      estimatedCompletionTime: new Date(Date.now() + 702000).toISOString(),
      warning: '',
    },
    {
      id: 'demo-dl-2',
      source: 'Sonarr',
      mediaType: 'tv',
      title: tv.title,
      year: tv.year,
      subtitle: 'Season 2 (10 episodes)',
      posterUrl: tv.posterUrl,
      quality: 'WEBDL-1080p',
      status: 'downloading',
      trackedState: 'downloading',
      trackedStatus: 'ok',
      size: 14.2 * 1024 ** 3,
      sizeleft: 9.4 * 1024 ** 3,
      progress: 34,
      timeleft: '00:26:15',
      estimatedCompletionTime: new Date(Date.now() + 1575000).toISOString(),
      warning: '',
    },
  ];
}

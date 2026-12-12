// Anime data from the AniList GraphQL API (https://anilist.co), with a small
// in-memory cache so repeat visits don't hit AniList's rate limit.

const ANILIST_URL = "https://graphql.anilist.co";
const REQUEST_TIMEOUT_MS = 15000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 300;

export const PER_PAGE = 24;

// Genres offered as filters. Names must match AniList's genre names exactly.
export const GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Mecha", "Music",
  "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports",
  "Supernatural", "Thriller",
];

const FORMAT_LABELS = {
  TV: "TV", TV_SHORT: "TV Short", MOVIE: "Movie", SPECIAL: "Special",
  OVA: "OVA", ONA: "ONA", MUSIC: "Music",
};

const STATUS_LABELS = {
  FINISHED: "Finished", RELEASING: "Airing", NOT_YET_RELEASED: "Upcoming",
  CANCELLED: "Cancelled", HIATUS: "On hiatus",
};

const MEDIA_FIELDS = `
  id
  idMal
  title { romaji english }
  episodes
  averageScore
  description(asHtml: false)
  coverImage { large color }
  bannerImage
  genres
  seasonYear
  format
  status
  siteUrl
`;

const LIST_QUERY = `
  query ($page: Int, $perPage: Int, $search: String, $genre: String, $sort: [MediaSort]) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage }
      media(type: ANIME, search: $search, genre: $genre, sort: $sort, isAdult: false) { ${MEDIA_FIELDS} }
    }
  }
`;

const BY_MAL_IDS_QUERY = `
  query ($ids: [Int], $perPage: Int) {
    Page(perPage: $perPage) { media(type: ANIME, idMal_in: $ids) { ${MEDIA_FIELDS} } }
  }
`;

const BY_ANILIST_IDS_QUERY = `
  query ($ids: [Int], $perPage: Int) {
    Page(perPage: $perPage) { media(type: ANIME, id_in: $ids) { ${MEDIA_FIELDS} } }
  }
`;

// ---------- Cache ----------
const cache = new Map();

async function cached(key, load) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const value = await load();
  cache.delete(key);
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
  if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return value;
}

// ---------- Requests ----------
async function request(query, variables) {
  let response;
  try {
    response = await fetch(ANILIST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw anilistError(`AniList request failed: ${err.message}`);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.data) {
    const detail = body?.errors?.[0]?.message || response.statusText;
    throw anilistError(`AniList responded ${response.status}: ${detail}`);
  }
  return body.data.Page;
}

function anilistError(message) {
  const err = new Error(message);
  err.publicMessage = "We couldn't reach the anime database right now. Please try again in a moment.";
  return err;
}

// ---------- Shaping results ----------
// AniList descriptions can contain HTML tags (<br>, <i>) and entities.
function cleanDescription(text) {
  if (!text) return null;
  return text
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// Favorites are stored by MyAnimeList ID (from when the app used the Jikan API),
// and AniList knows each anime's MAL ID, so saved favorites keep working. The few
// AniList entries with no MAL ID get an "al-<AniList id>" ID instead.
function animeId(media) {
  return media.idMal ? String(media.idMal) : `al-${media.id}`;
}

export function isValidAnimeId(id) {
  return typeof id === "string" && /^(\d{1,9}|al-\d{1,9})$/.test(id);
}

function toAnime(media) {
  const color = media.coverImage?.color;
  return {
    id: animeId(media),
    title: media.title.english || media.title.romaji,
    episodes: media.episodes || null,
    score: media.averageScore ? (media.averageScore / 10).toFixed(1) : null,
    synopsis: cleanDescription(media.description),
    image: media.coverImage?.large || null,
    banner: media.bannerImage || null,
    color: /^#[0-9a-f]{6}$/i.test(color || "") ? color : null,
    genres: media.genres || [],
    year: media.seasonYear || null,
    format: FORMAT_LABELS[media.format] || null,
    status: STATUS_LABELS[media.status] || null,
    url: media.siteUrl || null,
  };
}

// ---------- Public API ----------
// One page of anime. Pass search, genre and sort as AniList expects them.
export function fetchAnimePage({ page = 1, perPage = PER_PAGE, search, genre, sort = ["SCORE_DESC"] }) {
  const variables = { page, perPage, search, genre, sort };
  return cached(`list:${JSON.stringify(variables)}`, async () => {
    const result = await request(LIST_QUERY, variables);
    return {
      animeList: result.media.map(toAnime),
      hasNextPage: Boolean(result.pageInfo?.hasNextPage),
    };
  });
}

// Look up several anime by their stored IDs, 50 at a time (AniList's page limit),
// and return them in the same order as the IDs.
export async function fetchAnimeByIds(ids) {
  const validIds = ids.filter(isValidAnimeId);
  const malIds = validIds.filter(id => !id.startsWith("al-")).map(Number);
  const anilistIds = validIds.filter(id => id.startsWith("al-")).map(id => Number(id.slice(3)));

  const found = new Map();
  const lookups = [[BY_MAL_IDS_QUERY, malIds], [BY_ANILIST_IDS_QUERY, anilistIds]];
  for (const [query, list] of lookups) {
    for (let i = 0; i < list.length; i += 50) {
      const chunk = list.slice(i, i + 50);
      const media = await cached(`ids:${query === BY_MAL_IDS_QUERY ? "mal" : "al"}:${chunk.join(",")}`, async () =>
        (await request(query, { ids: chunk, perPage: 50 })).media
      );
      media.forEach(m => found.set(animeId(m), toAnime(m)));
    }
  }
  return validIds.map(id => found.get(id)).filter(Boolean);
}

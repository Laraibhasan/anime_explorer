import express from "express";
import axios from "axios";
import bodyParser from "body-parser";
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import GoogleStrategy from "passport-google-oauth2";
import session from "express-session";
import MongoStore from "connect-mongo";
import env from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const saltRounds = 10;

env.config();

mongoose.set('strictQuery', false);

// ---------- MongoDB connection ----------
const mongoConnection = mongoose.connect(process.env.MONGODB_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
  tls: true,
  tlsInsecure: true, // disable certificate validation for dev/testing only
});
// Last database error, shown (without the connection string) on /health
let lastDbError = null;
mongoConnection.catch(err => {
  lastDbError = err;
  console.error("MongoDB connection error:", err);
});

const db = mongoose.connection;
db.on("error", err => {
  lastDbError = err;
  console.error("MongoDB connection error:", err);
});

// ---------- Define Schemas & Models ----------
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  provider: { type: String, default: "local" }
});

const favoriteSchema = new mongoose.Schema({
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  anime_id: { type: String, required: true }
}, { indexes: [{ unique: true, fields: ['user_id', 'anime_id'] }] });

const User = mongoose.model("User", userSchema);
const Favorite = mongoose.model("Favorite", favoriteSchema);

// ---------- Middleware ----------
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Store sessions in MongoDB so logins survive across Vercel's serverless instances
// (the default in-memory store loses them). Without MONGODB_URI, e.g. when trying
// the app locally, fall back to the in-memory store.
const mongoClient = mongoConnection.then(m => m.connection.getClient());
mongoClient.catch(() => {}); // already logged above; don't crash the server over it

const sessionStore = process.env.MONGODB_URI
  ? MongoStore.create({
      clientPromise: mongoClient,
      collectionName: "sessions",
      ttl: 60 * 60 * 24, // 1 day, same as the cookie
    })
  : undefined;
// connect-mongo 4 doesn't handle a failed connection in its internal setup promise,
// which would crash the server; session requests still report the error themselves.
sessionStore?.collectionP?.catch(() => {});

app.use(
  session({
    secret: process.env.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24, // 1 day
      secure: false,
      httpOnly: true,
    },
  })
);

app.use(passport.initialize());
app.use(passport.session());

// ---------- Passport Local Strategy ----------
passport.use(
  new LocalStrategy(
    { usernameField: "email", passwordField: "password" },
    async (email, password, done) => {
      try {
        const user = await User.findOne({ email: email.trim() });
        if (!user) return done(null, false, { message: "User not found" });

        const valid = await bcrypt.compare(password.trim(), user.password);
        if (!valid) return done(null, false, { message: "Incorrect password" });
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    }
  )
);

// ---------- Passport Google Strategy ----------
passport.use(
  "google",
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      // Set GOOGLE_CALLBACK_URL to https://<your-site>/auth/google/callback in production
      callbackURL: process.env.GOOGLE_CALLBACK_URL || "http://localhost:3000/auth/google/callback",
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        let user = await User.findOne({ email: profile.email });
        if (!user) {
          user = await User.create({
            email: profile.email,
            password: "google", // Not used for OAuth users
            provider: "google"
          });
        }
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    }
  )
);

// ---------- Passport Session ----------
passport.serializeUser((user, done) => {
  done(null, user._id);
});

passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findById(id);
    done(null, user);
  } catch (err) {
    done(err);
  }
});

// ---------- AniList API helpers ----------
const ANILIST_URL = "https://graphql.anilist.co";
const PER_PAGE = 25;

// The genre dropdown in views/index.ejs uses the old Jikan/MyAnimeList genre IDs.
// AniList filters by genre name instead, so map the IDs to names here.
const GENRES = {
  1: "Action",
  2: "Adventure",
  4: "Comedy",
  8: "Drama",
  10: "Fantasy",
  14: "Horror",
  22: "Romance",
  24: "Sci-Fi",
  30: "Sports",
};

const MEDIA_FIELDS = `
  id
  idMal
  title { romaji english }
  episodes
  averageScore
  description(asHtml: false)
  coverImage { large }
`;

const LIST_QUERY = `
  query ($page: Int, $perPage: Int, $search: String, $genre: String, $sort: [MediaSort]) {
    Page(page: $page, perPage: $perPage) {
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

// AniList descriptions can contain HTML tags (<br>, <i>) and entities.
function cleanDescription(text) {
  if (!text) return null;
  return text
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// Favorites are stored by MyAnimeList ID (from when the app used Jikan), and AniList
// knows each anime's MAL ID, so existing favorites keep working. The few AniList
// entries with no MAL ID get an "al-<AniList id>" ID instead.
function animeId(media) {
  return media.idMal ? String(media.idMal) : `al-${media.id}`;
}

// Convert an AniList result into the shape the views and public/js/script.js expect
// (the same fields the Jikan API used to return).
function toAnime(media) {
  return {
    mal_id: animeId(media),
    title: media.title.english || media.title.romaji,
    episodes: media.episodes,
    score: media.averageScore ? (media.averageScore / 10).toFixed(1) : null,
    synopsis: cleanDescription(media.description),
    images: { jpg: { image_url: media.coverImage.large } },
  };
}

async function anilist(query, variables) {
  const response = await axios.post(ANILIST_URL, { query, variables }, { timeout: 15000 });
  return response.data.data.Page.media;
}

async function fetchAnimeList(variables) {
  const media = await anilist(LIST_QUERY, { perPage: PER_PAGE, ...variables });
  return media.map(toAnime);
}

// Look up several anime by their stored IDs, 50 at a time (AniList's page limit),
// and return them in the same order as the IDs.
async function fetchAnimeByIds(ids) {
  const malIds = ids.filter(id => /^\d+$/.test(id)).map(Number);
  const anilistIds = ids.filter(id => id.startsWith("al-")).map(id => Number(id.slice(3)));

  const found = new Map();
  for (const [query, list] of [[BY_MAL_IDS_QUERY, malIds], [BY_ANILIST_IDS_QUERY, anilistIds]]) {
    for (let i = 0; i < list.length; i += 50) {
      const media = await anilist(query, { ids: list.slice(i, i + 50), perPage: 50 });
      media.forEach(m => found.set(animeId(m), toAnime(m)));
    }
  }
  return ids.map(id => found.get(id)).filter(Boolean);
}

// Mark which anime in a list the logged-in user has favorited.
async function markFavorites(req, animeList) {
  if (!req.isAuthenticated()) return animeList;
  const favDocs = await Favorite.find({ user_id: req.user._id });
  const favorites = new Set(favDocs.map(f => f.anime_id));
  return animeList.map(anime => ({ ...anime, isFavorited: favorites.has(anime.mal_id) }));
}

// ---------- Routes ----------
// Quick check of whether the server can reach the database.
app.get("/health", (req, res) => {
  const states = ["disconnected", "connected", "connecting", "disconnecting"];
  const hideUri = text => String(text).replace(/mongodb(\+srv)?:\/\/\S+/g, "mongodb://[hidden]");
  res.json({
    database: states[mongoose.connection.readyState] || "unknown",
    mongodbUriSet: Boolean(process.env.MONGODB_URI),
    lastError: lastDbError ? `${lastDbError.name}: ${hideUri(lastDbError.message)}` : null,
  });
});

app.get("/", async (req, res) => {
  const page = parseInt(req.query.page, 10) || 1;
  try {
    // Fetch top anime
    const animeList = await markFavorites(req, await fetchAnimeList({ page, sort: ["SCORE_DESC"] }));

    if (req.get("X-Requested-With") === "XMLHttpRequest") {
      return res.json({ animeList, page });
    }
    res.render("index", { animeList, page, user: req.user || null });

  } catch (err) {
    console.error("GET / failed:", err.code || err.response?.status, err.message);
    res.status(500).send("Failed to fetch anime data");
  }
});

app.get("/login", (req, res) => {
  const showError = req.query.error;
  res.render("login", { error: showError });
});

app.get("/signup", (req, res) => res.render("signup"));

app.post(
  "/login",
  passport.authenticate("local", {
    failureRedirect: "/login?error=1",
    successRedirect: "/",
  })
);

app.post("/signup", async (req, res) => {
  const { email, password } = req.body;
  try {
    const existing = await User.findOne({ email });
    if (existing) return res.redirect("/login");

    const hash = await bcrypt.hash(password.trim(), saltRounds);
    const user = await User.create({ email: email.trim(), password: hash });
    req.login(user, err => {
      if (err) console.error(err);
      res.redirect("/");
    });
  } catch (err) {
    console.error(err);
    res.redirect("/signup?error=1");
  }
});

app.get("/favorites", async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect("/login");
  try {
    const favDocs = await Favorite.find({ user_id: req.user._id });
    const favoriteIds = favDocs.map(r => r.anime_id);

    const animeList = await fetchAnimeByIds(favoriteIds);

    if (req.get("X-Requested-With") === "XMLHttpRequest") {
      return res.json({ animeList });
    }
    res.render("favorites", { animeList, user: req.user });
  } catch (err) {
    console.error("GET /favorites failed:", err.code || err.response?.status, err.message);
    res.status(500).send("Server error");
  }
});

app.get("/logout", (req, res, next) => {
  req.logout(err => {
    if (err) return next(err);
    req.session.destroy(err => {
      if (err) return next(err);
      res.clearCookie("connect.sid");
      res.redirect("/");
    });
  });
});

app.get("/auth/google", passport.authenticate("google", { scope: ["profile", "email"] }));
app.get(
  "/auth/google/callback",
  passport.authenticate("google", { failureRedirect: "/login" }),
  (req, res) => res.redirect("/")
);

app.post("/favorites/add", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ error: "Not logged in" });

  const userId = req.user._id;
  const animeId = req.body.animeId;
  try {
    await Favorite.updateOne(
      { user_id: userId, anime_id: animeId },
      { $setOnInsert: { user_id: userId, anime_id: animeId } },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: "Database error" });
  }
});

app.post("/favorites/remove", async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ error: "Not logged in" });
  const userId = req.user._id;
  const animeId = req.body.animeId;
  try {
    await Favorite.deleteOne({ user_id: userId, anime_id: animeId });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to remove favorite" });
  }
});

app.get("/search", async (req, res) => {
  const query = req.query.q;
  const page = parseInt(req.query.page, 10) || 1;
  if (!query) return res.redirect("/");
  try {
    const animeList = await markFavorites(
      req,
      await fetchAnimeList({ page, search: query, sort: ["SEARCH_MATCH"] })
    );
    if (req.get("X-Requested-With") === "XMLHttpRequest") {
      return res.json({ animeList, page });
    }
    res.render("index", { animeList, page, user: req.user || null });
  } catch (err) {
    console.error("GET /search failed:", err.code || err.response?.status, err.message);
    res.status(500).send("Failed to search anime");
  }
});

app.get("/genre", async (req, res) => {
  const genre = GENRES[req.query.genre];
  const page = parseInt(req.query.page) || 1;
  if (!genre) return res.json({ animeList: [] });
  try {
    const animeList = await markFavorites(req, await fetchAnimeList({ page, genre, sort: ["SCORE_DESC"] }));
    res.json({ animeList });
  } catch (err) {
    console.error("GET /genre failed:", err.code || err.response?.status, err.message);
    res.status(500).json({ error: "Failed to fetch anime by genre" });
  }
});

app.listen(PORT, (error) => {
  if (error) {
    console.error(`Could not start server on port ${PORT}:`, error.message);
    process.exit(1);
  }
  console.log(`Server running at http://localhost:${PORT}`);
});

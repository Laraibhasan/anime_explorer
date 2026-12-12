import "dotenv/config";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import session from "express-session";
import passport, { googleEnabled, hashPassword, MIN_PASSWORD_LENGTH } from "./lib/auth.js";
import { Favorite, User, connectDb, createSessionStore, dbStatus, favoriteIdsFor, findUserByEmail } from "./lib/db.js";
import { GENRES, fetchAnimeByIds, fetchAnimePage, isValidAnimeId } from "./lib/anilist.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const isProduction = Boolean(process.env.VERCEL) || process.env.NODE_ENV === "production";

// ---------- App setup ----------
const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.set("trust proxy", 1); // Vercel sits behind a proxy; needed for secure cookies
app.disable("x-powered-by");

app.use(express.static(path.join(__dirname, "public"), { maxAge: isProduction ? "1h" : 0 }));
app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: false, limit: "10kb" }));

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  if (isProduction) throw new Error("SESSION_SECRET must be set in production");
  sessionSecret = crypto.randomBytes(32).toString("hex");
  console.warn("SESSION_SECRET is not set: using a temporary one (logins reset when the server restarts).");
}

const sessionOptions = {
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    httpOnly: true,
    sameSite: "lax",
    secure: "auto", // HTTPS-only cookie when the site is served over HTTPS
  },
};

// Logins are stored in MongoDB. Each request first waits for the database
// connection (see connectDb); if the database can't be reached, the page still
// works, just as a logged-out visitor (sessions kept in memory for that server only).
const memorySessions = session(sessionOptions);
let databaseSessions = null;

app.use(async (req, res, next) => {
  try {
    await connectDb();
  } catch {
    return memorySessions(req, res, next);
  }
  databaseSessions ??= session({ ...sessionOptions, store: createSessionStore() });
  databaseSessions(req, res, next);
});
app.use(passport.initialize());
app.use(passport.session());

// Changes on every deploy, so browsers fetch the new CSS/JS instead of a cached copy
const assetVersion = (process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now())).slice(0, 10);

// Values every page template can use
app.use((req, res, next) => {
  res.locals.assetVersion = assetVersion;
  res.locals.user = req.user || null;
  res.locals.path = req.path;
  res.locals.query = "";
  res.locals.genres = GENRES;
  res.locals.googleEnabled = googleEnabled;
  next();
});

// ---------- Helpers ----------
// Requests made by public/js/script.js (Load More, favorite buttons), which expect JSON back
const isAjax = req => req.get("X-Requested-With") === "XMLHttpRequest" || Boolean(req.is("application/json"));

function pageNumber(value) {
  const page = Number.parseInt(value, 10);
  return Number.isInteger(page) && page > 0 && page <= 500 ? page : 1;
}

// Only allow redirects to paths on this site (e.g. "/favorites"), never to other sites.
function safeNext(value) {
  return typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : "/";
}

async function markFavorites(user, animeList) {
  const favorites = new Set(await favoriteIdsFor(user));
  return animeList.map(anime => ({ ...anime, isFavorited: favorites.has(anime.id) }));
}

// Full page normally; for "Load More" (an AJAX request) just the new cards as HTML.
function renderList(req, res, next, view, data) {
  if (!isAjax(req)) return res.render(view, data);
  res.render("partials/cards", { animeList: data.animeList }, (err, html) => {
    if (err) return next(err);
    res.json({ html, hasNextPage: data.hasNextPage });
  });
}

function requireLogin(req, res, next) {
  if (req.isAuthenticated()) return next();
  if (isAjax(req)) return res.status(401).json({ error: "Not logged in" });
  res.redirect(req.method === "GET" ? `/login?next=${encodeURIComponent(req.originalUrl)}` : "/login");
}

// ---------- Browsing ----------
app.get("/", async (req, res, next) => {
  const page = pageNumber(req.query.page);
  const genre = GENRES.find(g => g.toLowerCase() === String(req.query.genre || "").toLowerCase());
  const showFeatured = page === 1 && !genre && !isAjax(req);

  const [result, trending] = await Promise.all([
    fetchAnimePage({ page, genre, sort: ["SCORE_DESC"] }),
    showFeatured ? fetchAnimePage({ page: 1, perPage: 12, sort: ["TRENDING_DESC"] }) : null,
  ]);
  const trendingList = trending ? await markFavorites(req.user, trending.animeList) : [];

  renderList(req, res, next, "index", {
    title: genre ? `${genre} anime` : null,
    heading: genre ? `Top ${genre}` : "Top rated of all time",
    genre: genre || null,
    animeList: await markFavorites(req.user, result.animeList),
    hasNextPage: result.hasNextPage,
    featured: trendingList.find(a => a.banner) || null,
    trending: trendingList,
  });
});

app.get("/search", async (req, res, next) => {
  const query = String(req.query.q || "").trim().slice(0, 100);
  if (!query) return res.redirect("/");
  const page = pageNumber(req.query.page);

  const result = await fetchAnimePage({ page, search: query, sort: ["SEARCH_MATCH"] });
  res.locals.query = query;
  renderList(req, res, next, "index", {
    title: `Search: ${query}`,
    heading: `Results for “${query}”`,
    genre: null,
    animeList: await markFavorites(req.user, result.animeList),
    hasNextPage: result.hasNextPage,
    featured: null,
    trending: [],
  });
});

// Old genre filter links (by MyAnimeList genre number) → the new genre pages
const OLD_GENRE_IDS = { 1: "Action", 2: "Adventure", 4: "Comedy", 8: "Drama", 10: "Fantasy", 14: "Horror", 22: "Romance", 24: "Sci-Fi", 30: "Sports" };
app.get("/genre", (req, res) => {
  const genre = OLD_GENRE_IDS[req.query.genre];
  res.redirect(genre ? `/?genre=${encodeURIComponent(genre)}` : "/");
});

// ---------- Favorites ----------
app.get("/favorites", requireLogin, async (req, res) => {
  const ids = await favoriteIdsFor(req.user);
  const animeList = (await fetchAnimeByIds(ids)).map(anime => ({ ...anime, isFavorited: true }));
  res.render("favorites", { title: "My favorites", animeList });
});

app.post("/favorites/add", requireLogin, async (req, res) => {
  const animeId = String(req.body.animeId || "");
  if (!isValidAnimeId(animeId)) return res.status(400).json({ error: "Invalid anime" });

  await Favorite.updateOne(
    { user_id: req.user._id, anime_id: animeId },
    { $setOnInsert: { user_id: req.user._id, anime_id: animeId } },
    { upsert: true }
  );
  res.json({ success: true });
});

app.post("/favorites/remove", requireLogin, async (req, res) => {
  const animeId = String(req.body.animeId || "");
  if (!isValidAnimeId(animeId)) return res.status(400).json({ error: "Invalid anime" });

  await Favorite.deleteOne({ user_id: req.user._id, anime_id: animeId });
  res.json({ success: true });
});

// ---------- Accounts ----------
const LOGIN_ERRORS = {
  invalid: "Incorrect email or password.",
  google: "Google sign-in didn't work. Please try again.",
  "google-off": "Google sign-in isn't set up on this server.",
};

const SIGNUP_ERRORS = {
  email: "Please enter a valid email address.",
  short: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
  mismatch: "The passwords don't match.",
  exists: "An account with this email already exists. Log in instead.",
  server: "Something went wrong creating your account. Please try again.",
};

app.get("/login", (req, res) => {
  if (req.isAuthenticated()) return res.redirect("/");
  res.render("login", {
    title: "Log in",
    error: LOGIN_ERRORS[req.query.error] || null,
    next: safeNext(req.query.next),
  });
});

app.post("/login", (req, res, next) => {
  const nextUrl = safeNext(req.body.next);
  passport.authenticate("local", (err, user) => {
    if (err) return next(err);
    if (!user) return res.redirect(`/login?error=invalid&next=${encodeURIComponent(nextUrl)}`);
    req.login(user, loginErr => (loginErr ? next(loginErr) : res.redirect(nextUrl)));
  })(req, res, next);
});

app.get("/signup", (req, res) => {
  if (req.isAuthenticated()) return res.redirect("/");
  res.render("signup", {
    title: "Sign up",
    error: SIGNUP_ERRORS[req.query.error] || null,
    minPasswordLength: MIN_PASSWORD_LENGTH,
  });
});

app.post("/signup", async (req, res, next) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "").trim();
  const confirmPassword = String(req.body.confirmPassword || "").trim();

  const error =
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? "email" :
    password.length < MIN_PASSWORD_LENGTH ? "short" :
    password !== confirmPassword ? "mismatch" :
    (await findUserByEmail(email)) ? "exists" :
    null;
  if (error) return res.redirect(`/signup?error=${error}`);

  try {
    const user = await User.create({ email, password: await hashPassword(password) });
    req.login(user, err => (err ? next(err) : res.redirect("/")));
  } catch (err) {
    console.error("Signup failed:", err.message);
    res.redirect(`/signup?error=${err.code === 11000 ? "exists" : "server"}`);
  }
});

app.get("/logout", (req, res, next) => {
  req.logout(err => {
    if (err) return next(err);
    req.session.destroy(() => {
      res.clearCookie("connect.sid");
      res.redirect("/");
    });
  });
});

app.get("/auth/google", (req, res, next) => {
  if (!googleEnabled) return res.redirect("/login?error=google-off");
  passport.authenticate("google", { scope: ["profile", "email"] })(req, res, next);
});

app.get(
  "/auth/google/callback",
  (req, res, next) => {
    if (!googleEnabled) return res.redirect("/login?error=google-off");
    passport.authenticate("google", { failureRedirect: "/login?error=google" })(req, res, next);
  },
  (req, res) => res.redirect("/")
);

// ---------- Status ----------
// Quick check of whether the server can reach the database.
app.get("/health", (req, res) => res.json(dbStatus()));

// ---------- Errors ----------
app.use((req, res) => {
  res.status(404).render("error", {
    title: "Page not found",
    status: 404,
    message: "This page doesn't exist. It may have moved, or the link may be wrong.",
  });
});

// Express 5 sends errors from async routes here automatically.
app.use((err, req, res, next) => {
  console.error(`${req.method} ${req.originalUrl} failed:`, err);
  if (res.headersSent) return next(err);
  const message = err.publicMessage || "Something went wrong on our side. Please try again in a moment.";
  if (isAjax(req)) return res.status(500).json({ error: message });
  res.status(500).render("error", { title: "Something went wrong", status: 500, message });
});

app.listen(PORT, error => {
  if (error) {
    console.error(`Could not start server on port ${PORT}:`, error.message);
    process.exit(1);
  }
  console.log(`Server running at http://localhost:${PORT}`);
});

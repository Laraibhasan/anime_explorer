# 🎌 Anime Explorer

A Netflix-style site for discovering anime: browse what's trending and top-rated, search by title, filter by genre, and save favorites to your account.

👉 **Live demo:** [anime--explorer.vercel.app](https://anime--explorer.vercel.app/)

## Features

- **Discover:** a featured banner and "Trending now" row, plus the top-rated anime of all time.
- **Search and genres:** search any title, or browse 16 genres. Every genre and search has its own link you can share.
- **Details:** click any anime for its synopsis, score, genres, year, episodes and a link to AniList.
- **Favorites:** tap the heart on any anime to save it. Your favorites page lists everything you've saved.
- **Accounts:** sign up with email and password, or continue with Google.
- **Works everywhere:** responsive layout for phones, tablets and desktops, with keyboard support.

## Tech stack

- **Backend:** Node.js, Express 5, EJS templates
- **Database:** MongoDB with Mongoose (users, favorites and login sessions)
- **Login:** Passport.js (email/password and Google OAuth), passwords hashed with bcrypt
- **Anime data:** [AniList GraphQL API](https://anilist.co) (free, no API key needed), cached in memory for 10 minutes
- **Frontend:** plain CSS and JavaScript, no build step

## Project structure

```
├── server.js            # Express app: settings, routes, error pages
├── lib/
│   ├── anilist.js       # Fetching anime from AniList, with caching
│   ├── auth.js          # Login with email/password and Google
│   └── db.js            # MongoDB connection, models, session store
├── views/
│   ├── index.ejs        # Home, genre and search pages
│   ├── favorites.ejs
│   ├── login.ejs
│   ├── signup.ejs
│   ├── error.ejs        # 404 and error pages
│   └── partials/        # Shared pieces: head, header, cards, footer, icons
└── public/
    ├── css/style.css
    └── js/script.js     # Details popup, favorites, Load more
```

## Run it locally

Requires Node.js 20.19 or newer.

```bash
npm install
npm run dev     # restarts when you change a file; or: npm start
```

Then open http://localhost:3000.

Without any settings, browsing, search and genres work, but accounts and favorites don't. For those, create a `.env` file in the project folder:

```env
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/DATABASE
SESSION_SECRET=any-long-random-text

# Optional: Google sign-in (the Google button is hidden without these)
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_CALLBACK_URL=http://localhost:3000/auth/google/callback
```

`.env` is in `.gitignore`, so it's never committed.

## Deploying to Vercel

1. Import the GitHub repo in Vercel. Express is detected automatically.
2. Under **Settings → Environment Variables**, add the variables above. Set `GOOGLE_CALLBACK_URL` to `https://<your-domain>/auth/google/callback`.
3. In **Google Cloud Console**, add that same URL to the OAuth client's **Authorized redirect URIs**.
4. In **MongoDB Atlas**, under **Network Access**, allow `0.0.0.0/0`, because Vercel's IP addresses change.

To check the database connection on a deployed site, open `/health`. It shows whether the database is connected and the last connection error, with the connection string hidden.

## License

MIT License © 2025 Laraib Hasan

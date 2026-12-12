import mongoose from "mongoose";
import MongoStore from "connect-mongo";

mongoose.set("strictQuery", false);

// ---------- Connection ----------
// On Vercel a server is frozen as soon as it has sent its response, so a connection
// started in the background never finishes. Instead, every request waits here for the
// connection (made once, then reused). If it fails, the next request tries again.
const RETRY_AFTER_MS = 5000;

let connecting = null;
let lastFailureAt = 0;
let lastDbError = null;

function recordDbError(err) {
  lastDbError = err;
  console.error("MongoDB connection error:", err.message);
}

mongoose.connection.on("connected", () => {
  lastDbError = null;
  console.log("MongoDB connected");
});
mongoose.connection.on("error", recordDbError);

export function connectDb() {
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose.connection);
  if (!process.env.MONGODB_URI) return Promise.reject(new Error("MONGODB_URI is not set"));
  if (connecting) return connecting;
  if (Date.now() - lastFailureAt < RETRY_AFTER_MS) return Promise.reject(lastDbError);

  connecting = mongoose
    .connect(process.env.MONGODB_URI, {
      tls: true, // Atlas only accepts encrypted connections; mongodb:// URLs don't turn this on themselves
      serverSelectionTimeoutMS: 10000,
    })
    .then(m => m.connection)
    .catch(err => {
      lastFailureAt = Date.now();
      recordDbError(err);
      throw err;
    })
    .finally(() => {
      connecting = null;
    });
  return connecting;
}

export function dbStatus() {
  const states = ["disconnected", "connected", "connecting", "disconnecting"];
  const hideUri = text => String(text).replace(/mongodb(\+srv)?:\/\/\S+/g, "mongodb://[hidden]");
  return {
    database: states[mongoose.connection.readyState] || "unknown",
    mongodbUriSet: Boolean(process.env.MONGODB_URI),
    lastError: lastDbError ? `${lastDbError.name}: ${hideUri(lastDbError.message)}` : null,
    // For "server selection" errors: why each database server couldn't be reached
    serverErrors: serverErrors(lastDbError).map(hideUri),
  };
}

function serverErrors(err) {
  const reason = err?.reason;
  if (!reason?.servers) return [];
  const servers = [...reason.servers.entries()].map(([address, server]) =>
    `${address}: ${server.type}${server.error ? ` (${server.error.message})` : ""}`
  );
  return [`topology: ${reason.type}, ${servers.length} server(s)`, ...servers];
}

// ---------- Sessions ----------
// Sessions are stored in MongoDB so logins survive across Vercel's serverless
// instances. Call this only after connectDb() has succeeded.
export function createSessionStore() {
  return MongoStore.create({
    client: mongoose.connection.getClient(),
    collectionName: "sessions",
    ttl: 60 * 60 * 24 * 7, // 7 days, same as the cookie
  });
}

// ---------- Models ----------
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true },
  password: { type: String, required: true },
  provider: { type: String, default: "local" },
});

const favoriteSchema = new mongoose.Schema({
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  anime_id: { type: String, required: true },
});
// One favorite per user per anime (also makes looking up a user's favorites fast)
favoriteSchema.index({ user_id: 1, anime_id: 1 }, { unique: true });

export const User = mongoose.model("User", userSchema);
export const Favorite = mongoose.model("Favorite", favoriteSchema);

// Emails are matched case-insensitively, so "Me@Mail.com" and "me@mail.com" are
// the same account (existing accounts may have been saved with capitals).
const caseInsensitive = { locale: "en", strength: 2 };

export function findUserByEmail(email) {
  return User.findOne({ email: email.trim() }).collation(caseInsensitive);
}

export async function favoriteIdsFor(user) {
  if (!user) return [];
  // Newest first
  const docs = await Favorite.find({ user_id: user._id }).sort({ _id: -1 }).select("anime_id").lean();
  return docs.map(d => d.anime_id);
}

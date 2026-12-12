import mongoose from "mongoose";
import MongoStore from "connect-mongo";

mongoose.set("strictQuery", false);

// ---------- Connection ----------
// Last database error, shown (without the connection string) on /health.
let lastDbError = null;

function recordDbError(err) {
  lastDbError = err;
  console.error("MongoDB connection error:", err.message);
}

const mongoConnection = process.env.MONGODB_URI
  ? mongoose.connect(process.env.MONGODB_URI, {
      // Atlas only accepts encrypted connections; mongodb:// (non-SRV) URLs don't turn this on themselves
      tls: true,
      connectTimeoutMS: 8000, // each attempt reports its error before the overall limit
      serverSelectionTimeoutMS: 25000,
    })
  : Promise.reject(new Error("MONGODB_URI is not set"));
mongoConnection.catch(recordDbError);
mongoose.connection.on("connected", () => console.log("MongoDB connected"));
mongoose.connection.on("error", recordDbError);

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
// Store sessions in MongoDB so logins survive across Vercel's serverless instances
// (the default in-memory store loses them). Without MONGODB_URI, e.g. when trying
// the app locally, fall back to the in-memory store.
export function createSessionStore() {
  if (!process.env.MONGODB_URI) return undefined;

  const clientPromise = mongoConnection.then(m => m.connection.getClient());
  clientPromise.catch(() => {}); // already logged above; don't crash the server over it

  const store = MongoStore.create({
    clientPromise,
    collectionName: "sessions",
    ttl: 60 * 60 * 24 * 7, // 7 days, same as the cookie
  });
  // connect-mongo 4 doesn't handle a failed connection in its internal setup promise,
  // which would crash the server; session requests still report the error themselves.
  store.collectionP?.catch(() => {});
  return store;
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

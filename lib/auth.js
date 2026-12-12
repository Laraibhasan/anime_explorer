import bcrypt from "bcryptjs";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import GoogleStrategy from "passport-google-oauth2";
import { User, findUserByEmail } from "./db.js";

const SALT_ROUNDS = 10;
export const MIN_PASSWORD_LENGTH = 6;

export function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

// ---------- Email + password ----------
passport.use(
  new LocalStrategy({ usernameField: "email", passwordField: "password" }, async (email, password, done) => {
    try {
      const user = await findUserByEmail(email);
      // Accounts created with Google have no usable password ("google" is a placeholder)
      if (!user || !user.password.startsWith("$2")) return done(null, false);

      const valid = await bcrypt.compare(password.trim(), user.password);
      return done(null, valid ? user : false);
    } catch (err) {
      return done(err);
    }
  })
);

// ---------- Google ----------
// Only turned on when its keys are set, so the app also runs locally without them.
export const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

if (googleEnabled) passport.use(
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
        const email = profile.email || profile.emails?.[0]?.value;
        if (!email) return done(null, false);

        const user =
          (await findUserByEmail(email)) ||
          (await User.create({ email, password: "google", provider: "google" }));
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    }
  )
);

// ---------- Sessions ----------
passport.serializeUser((user, done) => done(null, String(user._id)));

passport.deserializeUser(async (id, done) => {
  try {
    // A deleted account just means "logged out", not an error
    done(null, (await User.findById(id)) || false);
  } catch (err) {
    done(err);
  }
});

export default passport;

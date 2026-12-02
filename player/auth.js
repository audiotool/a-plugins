// Signing in to Audiotool for "Open in Audiotool" and "Add to project" (open.js, studio.js): OAuth with PKCE (public
// client, no secret) against the app 83100fb3, returning to the site's start page (the redirect URI) with ?code.
//
// Before the visitor leaves for Audiotool, what the click was for goes into localStorage as a pending record: the
// device as set on the page, the PKCE verifier, the page and the fallback link. Whichever tab comes back with ?code
// (the one opened for it, or this one where pop-ups are blocked) finishes from that record, so the sound survives a
// sign-up, a sign-in or a reload. The tokens stay in this browser, so later clicks skip all of it.

export const CLIENT_ID = "83100fb3-489d-48db-ada2-16884a65473b";
const AUTHORIZE = "https://oauth.audiotool.com/oauth2/auth";
const TOKEN = "https://oauth.audiotool.com/oauth2/token";
const ACCOUNTS = "https://accounts.audiotool.com";
const SCOPE = "project:write";
const TOKENS = "aplugins.audiotool.tokens";
const PENDING = "aplugins.audiotool.pending";
/** A sign-up with e-mail confirmation can take a while; older records count as abandoned. */
const PENDING_TTL_MS = 60 * 60 * 1000;
/** The query parameter of a page that Audiotool's sign-up returns to: go on with the pending record it names. */
export const RESUME_PARAM = "at-resume";

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode: this page only
  }
}

function base64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const randomKey = (n) => base64Url(crypto.getRandomValues(new Uint8Array(n)));

// --- tokens ---------------------------------------------------------------------------------------------------------

export const readTokens = () => readJson(TOKENS, null);
export const writeTokens = (t) => writeJson(TOKENS, t ?? null);

/** Whether this browser signed in before and can likely open without Audiotool's pages (no network). */
export function hasSession() {
  const t = readTokens();
  return !!(t && (t.refreshToken || (t.accessToken && t.expiresAt > Date.now() + 60_000)));
}

async function tokenRequest(body) {
  const res = await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Audiotool sign-in: ${json.error_description ?? json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? "", expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
}

/** The stored tokens, refreshed if needed; null when the visitor has to sign in. */
export async function storedTokens() {
  const stored = readTokens();
  if (stored?.accessToken && stored.expiresAt > Date.now() + 60_000) return stored;
  if (stored?.refreshToken) {
    try {
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: stored.refreshToken, client_id: CLIENT_ID });
      writeTokens(t);
      return t;
    } catch {
      writeTokens(null);
    }
  }
  return null;
}

// --- pending records ------------------------------------------------------------------------------------------------

function pendingAll() {
  const now = Date.now();
  return Object.fromEntries(Object.entries(readJson(PENDING, {})).filter(([, r]) => r && now - r.at < PENDING_TTL_MS));
}

/**
 * Saves what a click was for; returns the record with its key (also the OAuth state).
 * `intent` is "open" (with `device`, `deviceId`, `fallback`) or "signin" (Add to project: only the tokens).
 */
export function savePending(rec) {
  const all = pendingAll();
  const saved = { ...rec, key: randomKey(16), at: Date.now() };
  all[saved.key] = saved;
  writeJson(PENDING, all);
  return saved;
}

export const readPending = (key) => pendingAll()[key] ?? null;

function updatePending(rec) {
  const all = pendingAll();
  if (!all[rec.key]) return;
  all[rec.key] = rec;
  writeJson(PENDING, all);
}

export function dropPending(key) {
  const all = pendingAll();
  delete all[key];
  writeJson(PENDING, Object.keys(all).length ? all : null);
}

/** The newest open of this device that hasn't finished and whose sound wasn't put back on the page yet. */
export function unrestored(deviceId) {
  const recs = Object.values(pendingAll()).filter((r) => r.intent === "open" && r.deviceId === deviceId && r.device && !r.restored);
  const rec = recs.sort((a, b) => b.at - a.at)[0];
  if (!rec) return null;
  updatePending({ ...rec, restored: true });
  return rec;
}

// --- Audiotool's pages ----------------------------------------------------------------------------------------------

/** Audiotool's consent screen (sign-in first, with its own "Sign up" link that keeps the flow) for the record. */
export async function authorizeUrl(rec) {
  const verifier = randomKey(32);
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  updatePending({ ...rec, verifier });
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: rec.redirectUri, response_type: "code", scope: SCOPE, state: rec.key, code_challenge: challenge, code_challenge_method: "S256" });
  return `${AUTHORIZE}?${q}`;
}

/** This page again, with the record to go on with once Audiotool's sign-up returns here. */
export function resumeUrl(rec) {
  const u = new URL(location.href);
  u.hash = "";
  u.searchParams.set(RESUME_PARAM, rec.key);
  return u.href;
}

const UTM = /^utm_/;
function accountsUrl(path, returnTo) {
  const u = new URL(`${ACCOUNTS}/${path}`);
  u.searchParams.set("return_to", returnTo);
  // The visitor's campaign tags on the sign-up too, so it counts for the post that brought them.
  for (const [k, v] of new URL(returnTo).searchParams) if (UTM.test(k)) u.searchParams.set(k, v);
  return u.href;
}

/** Audiotool's sign-up and sign-in, back to `returnTo` (an address Audiotool's accounts allow: www.audiotool.com). */
export const signupUrl = (returnTo) => accountsUrl("signup", returnTo);
export const loginUrl = (returnTo) => accountsUrl("login", returnTo);

/**
 * On the redirect page: the record the returning ?code belongs to, with the tokens stored. Throws on a refusal or a
 * failed exchange (`err.rec` is the record where known); null when the address carries no sign-in result.
 */
export async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  const rec = readPending(q.get("state") ?? "");
  const fail = (message) => Object.assign(new Error(message), { rec });
  if (!rec?.verifier) throw fail("Audiotool sign-in: no pending click for this state");
  if (q.get("error")) throw fail(`Audiotool sign-in: ${q.get("error_description") ?? q.get("error")}`);
  try {
    writeTokens(await tokenRequest({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: rec.redirectUri, client_id: CLIENT_ID, code_verifier: rec.verifier }));
  } catch (err) {
    throw Object.assign(err, { rec });
  }
  return rec;
}

// Spotify from the page: sign-in without a secret (PKCE), looking tracks up, likes and playback.
const CLIENT_ID = "e640b483f901491cb227c6a14adab33d";
const SCOPES = "user-modify-playback-state user-read-playback-state user-library-modify user-library-read";
const TOKEN = "volna.spotify.1", LOGIN = "volna.login.1", FOUND = "volna.uris.1";
const API = "https://api.spotify.com/v1/";

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ } };
const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomText = () => base64url(crypto.getRandomValues(new Uint8Array(48)));

export class SpotifyError extends Error {
  constructor(status, message, reason) { super(message); Object.assign(this, { status, reason }); }
}

let token = read(TOKEN), renewing = null;
export const signedIn = () => !!token;
export const redirect = () => location.origin + location.pathname;

export async function signIn() {
  const verifier = randomText(), state = randomText();
  write(LOGIN, { verifier, state });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  location.assign("https://accounts.spotify.com/authorize?" + new URLSearchParams({
    client_id: CLIENT_ID, response_type: "code", redirect_uri: redirect(), state, scope: SCOPES,
    code_challenge_method: "S256", code_challenge: base64url(digest) }));
}

export function signOut() {
  token = null;
  localStorage.removeItem(TOKEN);
}

/** Call on every start. True when the page has just come back from a successful sign-in. */
export async function finishSignIn() {
  const answer = new URLSearchParams(location.search), login = read(LOGIN);
  if (!answer.has("state")) return false;
  localStorage.removeItem(LOGIN);
  if (!login || answer.get("state") !== login.state) return false; // not an answer to our question
  if (!answer.has("code")) throw new SpotifyError(0, "Spotify не дал доступ");
  await exchange({ grant_type: "authorization_code", code: answer.get("code"), redirect_uri: redirect(), code_verifier: login.verifier });
  return true;
}

async function exchange(form) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST", body: new URLSearchParams({ ...form, client_id: CLIENT_ID }) });
  const data = await response.json();
  if (!response.ok) {
    if (data.error === "invalid_grant") signOut(); // half a year has passed, or access was taken back
    throw new SpotifyError(401, "Нужно войти в Spotify заново", data.error);
  }
  token = { access: data.access_token, until: Date.now() + (data.expires_in - 60) * 1000, refresh: data.refresh_token || token?.refresh };
  write(TOKEN, token);
}

function renew() {
  renewing ??= exchange({ grant_type: "refresh_token", refresh_token: token.refresh }).finally(() => { renewing = null; });
  return renewing;
}

// Spotify counts requests, by kinds of them, and does not say how many are allowed. After a refusal
// that kind is left alone until the time it names, also after the page is opened again.
const PAUSES = "volna.quota.1", UNKNOWN_PAUSE = 15 * 60;
const kind = (path) => (path.startsWith("me/player") ? "player" : path.startsWith("me/library") ? "library" : path.split("/")[0]);
const pauses = read(PAUSES) || {};
const until = (time) => new Date(time).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
function overQuota(path) {
  const time = pauses[kind(path)];
  const day = time - Date.now() > 20 * 3600_000 ? "завтра " : "";
  return new SpotifyError(429, `Spotify просит передохнуть до ${day}${until(time)}: на сегодня слишком много запросов.`, "QUOTA_EXCEEDED");
}

export async function call(method, path, { query, body } = {}) {
  if (pauses[kind(path)] > Date.now()) throw overQuota(path);
  for (let attempt = 0; ; attempt++) {
    if (!token) throw new SpotifyError(401, "Нужно войти в Spotify");
    if (token.until < Date.now()) await renew();
    const response = await fetch(API + path + (query ? "?" + new URLSearchParams(query) : ""), {
      method, headers: { Authorization: `Bearer ${token.access}`, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body) });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* most player answers are empty */ }
    if (response.ok) return data;
    if (response.status === 401 && attempt === 0) { token.until = 0; continue; }
    const wait = Number(response.headers.get("Retry-After")) || 1;
    const quota = data?.error?.reason === "QUOTA_EXCEEDED";
    if (attempt < 2 && !quota && ((response.status === 429 && wait <= 5) || response.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      continue;
    }
    if (quota) {
      const named = Number(response.headers.get("Retry-After")) || UNKNOWN_PAUSE;
      pauses[kind(path)] = Date.now() + named * 1000;
      write(PAUSES, pauses);
      throw overQuota(path);
    }
    throw new SpotifyError(response.status, data?.error?.message || `Spotify: ${response.status}`, data?.error?.reason);
  }
}

// -- tracks ------------------------------------------------------------------

export const plain = (text) =>
  (text || "").normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[([].*?[)\]]/g, " ")
    .replace(/\s[-–—]\s.*$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim() || (text || "").toLowerCase();
const OTHER_TAKE = /\b(live|remix|karaoke|instrumental|demo|acoustic|cover|tribute|sped up|slowed|session)\b/i;

export function bestMatch(track, items, byCode) {
  const names = track.names.map(plain);
  const fitting = items.filter((item) => {
    const artist = item.artists.some(({ name }) => names.includes(plain(name))), title = plain(item.name) === plain(track.title);
    if (OTHER_TAKE.test(item.name.replace(/^[^([–—-]*/, "")) && !OTHER_TAKE.test(track.title)) return false;
    return byCode ? artist || title : artist && title;
  });
  const gap = (item) => Math.abs(item.duration_ms - (track.length || item.duration_ms));
  return fitting.sort((a, b) => gap(a) - gap(b))[0] || null;
}

const found = read(FOUND) || {};

/** Fills track.uri and track.image; uri stays null when Spotify does not have the track. */
export async function find(track) {
  if (track.uri === undefined && found[track.id]) Object.assign(track, found[track.id]);
  if (track.uri !== undefined) return track.uri;
  const clean = (text) => text.replaceAll('"', " ");
  const questions = [...track.isrc.slice(0, 1).map((code) => `isrc:${code}`),
    `track:"${clean(track.title)}" artist:"${clean(track.names[0])}"`];
  let match = null;
  for (const q of questions) {
    const answer = await call("GET", "search", { query: { q, type: "track", limit: 10 } });
    match = bestMatch(track, answer.tracks.items.filter(Boolean), q.startsWith("isrc:"));
    if (match) break;
  }
  const images = match?.album?.images || [];
  found[track.id] = { uri: match?.uri || null, image: (images.find((i) => i.width === 640) || images[0])?.url || null };
  write(FOUND, found);
  Object.assign(track, found[track.id]);
  return track.uri;
}

// -- likes ---------------------------------------------------------------------

const PORTION = 40;

/** Adds to "Любимые треки". Returns the uris that were not there before: only those are ours to remove. */
export async function addToLibrary(uris) {
  const added = [];
  for (let i = 0; i < uris.length; i += PORTION) {
    const part = uris.slice(i, i + PORTION);
    const there = await call("GET", "me/library/contains", { query: { uris: part.join() } });
    const missing = part.filter((_, n) => !there[n]);
    if (missing.length) await call("PUT", "me/library", { query: { uris: missing.join() } });
    added.push(...missing);
  }
  return added;
}

export const removeFromLibrary = (uri) => call("DELETE", "me/library", { query: { uris: uri } });

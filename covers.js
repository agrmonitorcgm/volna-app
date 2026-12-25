// Covers and 30-second previews from Apple's public search; the Cover Art Archive is the slow fallback.
const KEY = "volna.art.1";
const plain = (text) =>
  text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .replace(/[([].*?[)\]]/g, " ").replace(/\s[-–—]\s.*$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

let known = {};
try { known = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* a private window: just no memory */ }
const pending = new Map();

export function matches(track, result) {
  const artist = plain(result.artistName || "");
  return plain(result.trackName || "") === plain(track.title)
    && track.names.some((name) => plain(name) && (artist.includes(plain(name)) || plain(name).includes(artist)));
}

// Apple allows about twenty questions a minute: ask one at a time, and rest after a refusal.
const GAP = 900, REST = 60_000;
let line = Promise.resolve(), restUntil = 0;
const inTurn = (task) => {
  const turn = line.then(task);
  line = turn.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, GAP)));
  return turn;
};

async function search(track) {
  if (Date.now() < restUntil) throw new Error("resting");
  const query = new URLSearchParams({ term: `${track.names[0]} ${track.title}`, media: "music", entity: "song", limit: 8 });
  const response = await fetch(`https://itunes.apple.com/search?${query}`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) restUntil = Date.now() + REST;
    throw new Error(`search ${response.status}`);
  }
  const hit = (await response.json()).results.find((result) => matches(track, result));
  return hit
    ? { cover: hit.artworkUrl100.replace("100x100", "600x600"), preview: hit.previewUrl || "", page: hit.trackViewUrl }
    : {};
}

/** Cover of a track if it is already known, without asking anybody. */
export const knownCover = (track) => known[track.id]?.cover || "";

/** {cover, preview, page} for a track; asked once and remembered. */
export function art(track) {
  if (known[track.id]) return Promise.resolve(known[track.id]);
  if (!pending.has(track.id)) {
    pending.set(track.id, inTurn(() => search(track)).then((found) => {
      if (!found.cover && track.cover) found.cover = `https://coverartarchive.org/release/${track.cover}/front-500`;
      known[track.id] = found;
      try { localStorage.setItem(KEY, JSON.stringify(known)); } catch { /* full or blocked */ }
      return found;
    }).catch(() => ({ cover: track.cover ? `https://coverartarchive.org/release/${track.cover}/front-500` : "", failed: true }))
      .finally(() => pending.delete(track.id)));
  }
  return pending.get(track.id);
}

/** Loads the picture so that it appears at once; null when there is none. */
export function loadImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/** Three lively colours of a cover as [r, g, b] in 0..1, or null for a grey one. */
export function palette(image) {
  const size = 32, canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0, size, size);
  let pixels;
  try { pixels = context.getImageData(0, 0, size, size).data; } catch { return null; }
  const buckets = Array.from({ length: 12 }, () => ({ weight: 0, rgb: [0, 0, 0] }));
  for (let i = 0; i < pixels.length; i += 4) {
    const rgb = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255];
    const high = Math.max(...rgb), low = Math.min(...rgb), chroma = high - low;
    if (chroma < 0.12 || high < 0.18) continue;
    const [r, g, b] = rgb;
    const hue = ((high === r ? (g - b) / chroma : high === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma) + 6) % 6;
    const bucket = buckets[Math.floor(hue * 2) % 12], weight = chroma * high;
    bucket.weight += weight;
    rgb.forEach((value, n) => { bucket.rgb[n] += (value / high) * weight; });
  }
  const lively = buckets.filter((b) => b.weight > 6).sort((a, b) => b.weight - a.weight).slice(0, 3)
    .map((b) => b.rgb.map((value) => value / b.weight));
  if (!lively.length) return null;
  for (const color of lively) { // pale covers still give a coloured light, not a white one
    const top = Math.max(...color), floor = Math.min(...color), stretch = floor > 0.3 ? (top - 0.3) / (top - floor || 1) : 1;
    color.forEach((value, n) => { color[n] = top - (top - value) * stretch; });
  }
  while (lively.length < 3) lively.push(lively[0].map((v, n) => Math.min(1, v * 0.75 + [0.22, 0.1, 0.3][n])));
  return lively;
}

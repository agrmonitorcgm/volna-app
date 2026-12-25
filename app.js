import { art, knownCover, loadImage, palette } from "./covers.js?v=63245780";
import { createGlow } from "./glow.js?v=63245780";
import { previewPlayer, spotifyPlayer } from "./players.js?v=63245780";
import { loadPool, rememberKey } from "./pool.js?v=63245780";
import { addToLibrary, find, finishSignIn, removeFromLibrary, signIn, signOut, signedIn } from "./spotify.js?v=63245780";
import { ACTIVITIES, CHARACTERS, MOODS, NO_SETTINGS, YEARS, allowed, chosen, isOn, newState, plan, react, suggest, toggle, withFinds } from "./wave.js?v=63245780";

const $ = (id) => document.getElementById(id);
const STORE = "volna.state.1";
const GROUPS = { activity: ["Занятие", ACTIVITIES], mood: ["Настроение", MOODS], character: ["Характер", CHARACTERS], years: ["Годы", YEARS] };
const COLORS = {
  none: [[0.45, 0.3, 1], [1, 0.3, 0.55], [1, 0.62, 0.25]],
  calm: [[0.2, 0.55, 1], [0.25, 0.85, 0.8], [0.6, 0.55, 1]],
  energetic: [[1, 0.25, 0.2], [1, 0.62, 0.1], [1, 0.2, 0.6]],
  happy: [[1, 0.8, 0.15], [1, 0.45, 0.35], [0.45, 0.9, 0.45]],
  sad: [[0.25, 0.35, 0.95], [0.5, 0.4, 0.9], [0.2, 0.6, 0.85]],
  dark: [[0.6, 0.1, 0.25], [0.35, 0.15, 0.7], [0.85, 0.2, 0.2]],
};
const glow = createGlow($("glow"));

let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* private window */ }
let state = newState(saved.state), settings = { ...NO_SETTINGS, ...saved.settings };
let tracks = [], byId = new Map(), queue = [], current = null, undo = null, toastTimer = 0, player = null, spotify = false, attempt = 0;
const silent = new Set(); // nothing to play: no preview, or not in Spotify

function save() {
  state = withFinds({ ...state, played: state.played.slice(-3000) }, byId);
  try { localStorage.setItem(STORE, JSON.stringify({ state, settings })); } catch { /* not remembered, still plays */ }
}

const initials = (track) => track.artist.replace(/[^\p{L}\p{N} ]/gu, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "♪";
const spotifyLink = (track) => track.uri ? `https://open.spotify.com/track/${track.uri.split(":")[2]}`
  : `https://open.spotify.com/search/${encodeURIComponent(`${track.names[0]} ${track.title}`)}/tracks`;
const icon = (button, name) => button.querySelector("use").setAttribute("href", `#i-${name}`);

/** Spotify shows covers to everybody without a quota; Apple and the archive are for the rest. */
async function coverOf(track) {
  if (!track.image && track.uri) {
    try {
      const response = await fetch(`https://open.spotify.com/oembed?url=${track.uri}`, { signal: AbortSignal.timeout(6000) });
      const { thumbnail_url: small } = await response.json();
      track.image = small.replace("ab67616d00001e02", "ab67616d0000b273"); // the same picture, 640 wide
    } catch { /* the other sources follow */ }
  }
  return track.image || (await art(track)).cover;
}

// A steady draw of luck per track, so that a reaction changes the queue only where taste says so.
const session = Math.random();
const luck = (track) => {
  let hash = session * 1e9;
  for (let i = 0; i < 12; i++) hash = (hash * 31 + track.id.charCodeAt(i)) % 1e9;
  return hash / 1e9;
};

// -- queue ------------------------------------------------------------------

function refill() {
  // Played tracks stay in the list: plan() skips them but keeps their artists from coming up again too soon.
  const options = tracks.filter((track) => !silent.has(track.id) || state.played.includes(track.id));
  if (spotify) { // tracks already found in Spotify need no searching
    const ready = options.filter((track) => track.uri);
    queue = plan(ready, state, settings, 24, luck);
    if (queue.length < 6) queue = plan(options.filter((track) => track.uri !== null), state, settings, 24, luck);
  } else queue = plan(options, state, settings, 24, luck);
  if ($("turns-next").textContent) showNext(); // keep the promise on the screen true
  if (spotify) {
    queue.slice(0, 2).forEach((track) => track.image && loadImage(track.image));
    return;
  }
  for (const track of queue.slice(0, 2)) {
    art(track).then((found) => {
      if (!found.preview && !found.failed && !silent.has(track.id)) {
        silent.add(track.id);
        if (queue.includes(track)) refill();
        return;
      }
      loadImage(found.cover); // into the browser cache, to appear at once
    });
  }
}

function thumb(track) {
  const box = document.createElement("span");
  box.className = "thumb";
  box.textContent = initials(track);
  coverOf(track).then(loadImage).then((image) => {
    if (image) { box.textContent = ""; box.style.backgroundImage = `url("${image.src}")`; }
  });
  return box;
}

// -- where to go next: suggestions ------------------------------------------------

const TURNS = 10, CHANGE_EVERY = 45_000, HANDS_OFF = 12_000;
let touchedAt = 0;

function chip(item) {
  const button = document.createElement("button"), name = document.createElement("span");
  button.className = "chip";
  button.setAttribute("aria-pressed", String(isOn(settings, item)));
  name.textContent = item.name;
  button.append(name);
  if (item.kind === "near") { // a round cover where one is already at hand
    const cover = tracks.filter((track) => track.artistId === item.id).map((track) => track.image || knownCover(track)).find((url) => /mzstatic|scdn/.test(url));
    if (cover) {
      const image = new Image();
      Object.assign(image, { src: cover.replace("600x600", "100x100"), alt: "" });
      button.prepend(image);
    }
  }
  button.onclick = () => {
    settings = toggle(settings, item);
    changed();
    button.setAttribute("aria-pressed", String(isOn(settings, item)));
    showNext();
  };
  return button;
}

function showTurns() {
  const ready = spotify ? tracks.filter((track) => track.uri) : tracks;
  const items = suggest(ready.length > 60 ? ready : tracks, state, settings, current, TURNS);
  $("chips").replaceChildren(...items.map((item, n) => {
    const button = chip(item);
    button.style.animationDelay = `${n * 25}ms`;
    return button;
  }));
  $("turns-next").textContent = "";
  fitTurns();
}

/** Suggestions beyond the last whole line are out of sight, so out of reach too. */
function fitTurns() {
  const box = $("chips"), chips = [...box.children];
  chips.forEach((one) => { one.hidden = false; });
  const end = box.getBoundingClientRect().bottom + 1;
  chips.filter((one) => one.getBoundingClientRect().bottom > end).forEach((one) => { one.hidden = true; });
}

/** After a tap: a word on what the new direction brings. */
function showNext() {
  $("turns-next").textContent = queue.length ? `следующим будет ${queue[0].artist}` : "";
}

for (const event of ["pointerdown", "pointermove", "keydown", "scroll"]) {
  addEventListener(event, () => { touchedAt = Date.now(); }, { passive: true });
}
setInterval(() => { // never under the finger
  if (current && !document.hidden && Date.now() - touchedAt > HANDS_OFF) showTurns();
}, CHANGE_EVERY);
$("shuffle").onclick = showTurns;

// -- playing ------------------------------------------------------------------

async function play(track) {
  if (!track && settings.tags.length + settings.near.length) { // that direction is used up: carry on without it
    const names = [...settings.tags, ...settings.near.map((near) => `как ${near.name}`)].join(", ");
    settings = { ...settings, tags: [], near: [] };
    changed();
    toast(`${names}: треки закончились, идём дальше`);
    track = queue[0];
  }
  if (!track) return finish();
  show(track);
  refill();
  showTurns();
  $("progress").firstElementChild.style.transform = "scaleX(0)";
  const mine = ++attempt, wanted = () => mine === attempt; // a second tap replaces the first
  $("toggle").setAttribute("aria-busy", "true");
  try {
    const handed = await player.play(track, queue, wanted);
    if (!wanted()) return;
    if (handed) queue = handed; // what will really follow
    else { // not in Spotify after all
      silent.add(track.id);
      state = { ...state, played: state.played.filter((id) => id !== track.id) };
      refill();
      play(queue[0]);
    }
  } catch (error) {
    if (wanted()) problem({ text: error.message });
    if (!signedIn() && spotify) choosePlayer();
  } finally {
    if (mine === attempt) $("toggle").removeAttribute("aria-busy");
  }
}

/** Puts a track on the screen; the sound is somebody else's business. */
async function show(track) {
  current = track;
  state = { ...state, played: [...state.played.filter((id) => id !== track.id), track.id] };
  save();
  $("intro").hidden = true;
  $("player").hidden = false;
  $("title").textContent = track.title;
  $("artist").textContent = track.artist;
  showWhy();
  $("cover").setAttribute("aria-label", `Открыть в Spotify: ${track.artist} — ${track.title}`);
  $("cover-letters").textContent = initials(track);
  $("cover").classList.add("loading");
  $("cover").querySelectorAll("img").forEach((image) => image.remove());
  showLike();
  glow.set(track.energy);
  placeGlow();

  const link = () => { if (current === track) $("cover").href = spotifyLink(track); };
  link();
  const image = await loadImage(await coverOf(track));
  if (current !== track) return;
  link();
  $("cover").classList.remove("loading");
  if (image) {
    image.alt = "";
    $("cover").append(image);
  }
  setBackdrop(image);
  glow.colors((image && palette(image)) || COLORS[settings.mood || "none"]);
  if (!spotify && "mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title, artist: track.artist, album: track.album, artwork: image ? [{ src: image.src, sizes: "600x600" }] : [] });
  }
}

function showWhy() {
  $("names").classList.remove("trouble");
  $("why").textContent = [current.year, current.tags[0], current.why].filter(Boolean).join(" · ");
}

function problem({ text, link }) {
  $("names").classList.add("trouble");
  $("why").textContent = text;
  if (link) {
    const open = document.createElement("a");
    Object.assign(open, { href: link, target: "_blank", rel: "noreferrer", textContent: "Открыть Spotify" });
    $("why").append(" ", open);
  }
}

/** The cover stretched over the whole screen, barely visible; the old one fades as the new one appears. */
function setBackdrop(image) {
  for (const old of $("backdrop").children) {
    old.classList.remove("shown");
    setTimeout(() => old.remove(), 2200);
  }
  if (!image) return;
  const wide = image.cloneNode();
  $("backdrop").append(wide);
  void wide.offsetWidth; // lets the fade start from nothing
  wide.classList.add("shown");
}

function finish() {
  attempt++;
  setBackdrop(null);
  player.stop();
  current = null;
  $("player").hidden = true;
  $("intro").hidden = false;
  $("intro-text").textContent = "Под эти настройки треки закончились. Измени их, и волна пойдёт дальше.";
  glow.set(0.3);
  placeGlow();
}

function next(kind) {
  const promised = queue[0]; // already named on the screen: only a dislike may change it
  if (current && kind) state = react(state, current, kind);
  save();
  if (kind === "dislike") refill();
  play(kind === "dislike" ? queue[0] : promised);
}

function showToggle() {
  const { playing } = player;
  icon($("toggle"), playing ? "pause" : "play");
  $("toggle").setAttribute("aria-label", playing ? "Пауза" : "Играть");
  if (current && playing) showWhy(); // whatever was wrong is over
  if (current) glow.set(playing ? current.energy : 0.12);
}

function showLike() {
  $("like").setAttribute("aria-pressed", String(!!current && state.liked.includes(current.id)));
  $("finds-count").textContent = state.liked.filter((id) => byId.has(id)).length || "";
}

function toast(text, action) {
  clearTimeout(toastTimer);
  undo = action;
  $("toast").firstElementChild.textContent = text;
  $("toast").hidden = false;
  $("toast").querySelector("button").hidden = !action;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5000);
}

$("start").onclick = () => {
  if (!queue.length) refill();
  play(queue[0]);
};
$("toggle").onclick = () => { if (player.toggle() === false) play(current); };
$("next").onclick = () => next(player.progress > 0.6 ? "done" : "skip");
$("dislike").onclick = () => {
  const before = state, track = current;
  next("dislike");
  toast("Больше не предложу", () => { state = before; play(track); });
};
$("like").onclick = () => {
  if (state.liked.includes(current.id)) {
    unlike(current);
  } else {
    keep([current]);
    state = react(state, current, "like");
    $("like").classList.remove("pop");
    void $("like").offsetWidth; // restarts the animation
    $("like").classList.add("pop");
  }
  save();
  showLike();
  refill();
  player.planChanged();
};

// -- "Любимые треки" in Spotify ------------------------------------------------------

/** Adds to the library and remembers which tracks were not there before: only those may be removed later. */
async function keep(list) {
  if (!spotify) return false;
  const uris = list.map((track) => track.uri).filter(Boolean);
  try {
    const added = await addToLibrary(uris);
    state = { ...state, saved: [...new Set([...(state.saved || []), ...uris])], ours: [...new Set([...(state.ours || []), ...added])] };
    save();
    return true;
  } catch (error) {
    toast(`Не добавилось в «Любимые»: ${error.message}`);
    return false;
  }
}

function unlike(track) {
  state = { ...state, liked: state.liked.filter((id) => id !== track.id) };
  if (spotify && track.uri && state.ours?.includes(track.uri)) {
    removeFromLibrary(track.uri).catch((error) => toast(`Не убралось из «Любимых»: ${error.message}`));
  }
  const without = (list) => (list || []).filter((uri) => uri !== track.uri);
  state = { ...state, saved: without(state.saved), ours: without(state.ours) };
  save();
}

/** Finds that are not in the library yet: made before Spotify was connected. */
const notKept = () => state.liked.map((id) => byId.get(id)).filter((track) => track && track.uri !== null && !state.saved?.includes(track.uri));

$("keep-all").onclick = async () => {
  $("keep-all").disabled = true;
  const list = notKept();
  for (const track of list) await find(track).catch(() => null);
  const done = await keep(list);
  $("keep-all").disabled = false;
  showFinds();
  if (done) toast("Находки теперь в «Любимых треках»");
};
$("toast").querySelector("button").onclick = () => { $("toast").hidden = true; undo?.(); };
setInterval(() => {
  if (current && !document.hidden) $("progress").firstElementChild.style.transform = `scaleX(${player.progress})`;
}, 500);
if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("nexttrack", () => $("next").click());
}

// -- settings and finds ----------------------------------------------------------

function showSettings() {
  $("groups").replaceChildren(...Object.entries(GROUPS).map(([group, [title, options]]) => {
    const set = document.createElement("fieldset"), legend = document.createElement("legend"), chips = document.createElement("div");
    legend.textContent = title;
    chips.className = "chips";
    for (const [id, { name }] of Object.entries(options)) {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.textContent = name;
      chip.setAttribute("aria-pressed", String(settings[group] === id));
      chip.onclick = () => {
        settings = { ...settings, [group]: settings[group] === id ? null : id };
        changed();
        [...$("groups").querySelectorAll(".chip")].find((c) => c.textContent === name)?.focus();
      };
      chips.append(chip);
    }
    set.append(legend, chips);
    return set;
  }));
  const on = chosen(settings);
  $("tune-text").textContent = on.map(({ name }) => name).join(", ") || "Настроить";
  $("reset").hidden = !on.length;
  const left = tracks.filter((track) => allowed(track, state, settings)).length;
  $("fit-count").textContent = `Незнакомых треков в запасе: ${left}`;
}

function changed() {
  save();
  showSettings();
  refill();
  player.planChanged();
  if (!current) {
    glow.colors(COLORS[settings.mood || "none"]);
    $("intro-text").textContent = queue.length ? invite() : "Под такие настройки ничего нет. Убери что-нибудь.";
    $("start").disabled = !queue.length;
  }
}

function showFinds() {
  const liked = state.liked.map((id) => byId.get(id)).filter(Boolean).reverse();
  $("keep-all").hidden = !spotify || !notKept().length;
  $("finds-empty").hidden = liked.length > 0;
  $("finds-list").replaceChildren(...liked.map((track) => {
    const item = document.createElement("li"), text = document.createElement("span"), link = document.createElement("a"), remove = document.createElement("button");
    const title = document.createElement("span"), artist = document.createElement("small");
    title.textContent = track.title;
    artist.textContent = track.artist;
    text.className = "text";
    text.append(title, artist);
    Object.assign(link, { href: spotifyLink(track), target: "_blank", rel: "noreferrer", textContent: "Spotify" });
    remove.setAttribute("aria-label", `Убрать из находок: ${track.title}`);
    remove.innerHTML = '<svg><use href="#i-close"/></svg>';
    remove.onclick = () => { unlike(track); showLike(); showFinds(); };
    item.append(thumb(track), text, link, remove);
    return item;
  }));
}

$("tune-open").onclick = () => { showSettings(); $("tune").showModal(); };
$("finds-open").onclick = () => { showFinds(); $("finds").showModal(); };
$("reset").onclick = () => { settings = { ...NO_SETTINGS }; changed(); showTurns(); };
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".close").onclick = () => dialog.close();
  dialog.onclick = (event) => { if (event.target === dialog && event.offsetY < 0 || event.target === dialog && !inside(dialog, event)) dialog.close(); };
}
function inside(element, { clientX: x, clientY: y }) {
  const box = element.getBoundingClientRect();
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

// -- light and start -----------------------------------------------------------------

function placeGlow(atOnce) {
  const box = (current ? $("cover") : $("start")).getBoundingClientRect();
  const radius = current ? box.width * 0.78 : Math.min(innerWidth * 0.44, innerHeight * 0.32);
  glow.place(box.left + box.width / 2, box.top + box.height / 2, radius, atOnce);
}
addEventListener("resize", () => { placeGlow(); if (current) fitTurns(); });
for (const pinch of ["gesturestart", "gesturechange"]) document.addEventListener(pinch, (event) => event.preventDefault(), { passive: false });
new ResizeObserver(() => placeGlow()).observe($("cover"));
new ResizeObserver(() => placeGlow()).observe(document.body);
document.querySelector("main").addEventListener("scroll", () => placeGlow(true), { passive: true });

// -- Spotify or previews -------------------------------------------------------------

const invite = () => (spotify
  ? "Музыка, которую ты ещё не слышал. Играет в твоём Spotify."
  : "Музыка, которую ты ещё не слышал. Без Spotify звучат отрывки по 30 секунд.");

function choosePlayer() {
  player?.stop();
  spotify = signedIn();
  player = (spotify ? spotifyPlayer : previewPlayer)({
    change: showToggle,
    ended: () => (spotify ? play(queue[0]) : next("done")),
    retry: () => play(current),
    problem,
    device(name) {
      $("device").querySelector("span").textContent = name ? `Играет на: ${name}` : "Выбрать, где играть";
    },
    moved(track, rest) { // Spotify went on by itself, perhaps while the screen was off
      const passed = queue.slice(0, queue.indexOf(track));
      state = { ...state, played: [...state.played, ...passed.map(({ id }) => id)] };
      queue = rest;
      show(track);
      showTurns();
    },
  });
  silent.clear();
  $("connect").hidden = spotify || !canConnect;
  $("disconnect").hidden = !spotify;
  $("device").hidden = !spotify; // its line is there from the start, so nothing jumps later
  $("device").querySelector("span").textContent = "Выбрать, где играть";
  showToggle();
}

$("device").onclick = async () => {
  $("devices").replaceChildren();
  $("devices-note").textContent = "Ищу устройства…";
  $("where").showModal();
  try {
    const list = await player.devices();
    $("devices").replaceChildren(...list.map((one) => {
      const button = document.createElement("button");
      button.className = "chip";
      button.textContent = one.name;
      button.setAttribute("aria-pressed", String(one.on));
      button.onclick = () => {
        $("where").close();
        player.moveTo(one).then((moved) => { if (!moved && current) play(current); }).catch((error) => problem({ text: error.message }));
      };
      return button;
    }));
    $("devices-note").textContent = list.length ? "Нет нужного? Открой на нём Spotify и загляни сюда снова." : "Spotify нигде не запущен. Открой его и загляни сюда снова.";
  } catch (error) {
    $("devices-note").textContent = error.message;
  }
};

// Spotify returns only to an address it knows, and that is the published page.
const canConnect = location.protocol === "https:";
$("connect").onclick = () => signIn();
$("disconnect").onclick = () => {
  signOut();
  choosePlayer();
  $("tune").close();
  finish();
  changed();
};

$("start").disabled = true;
placeGlow(true);
glow.colors(COLORS[settings.mood || "none"]);
let trouble = "";
try {
  await finishSignIn(); // reads Spotify's answer from the address, so it goes before the address is tidied
} catch (error) {
  trouble = error.message;
}
const key = rememberKey();
choosePlayer();
try {
  ({ tracks } = await loadPool(key));
  byId = new Map([...Object.entries(state.finds || {}), ...tracks.map((track) => [track.id, track])]);
  $("start").disabled = false;
  changed();
  showLike();
  if (trouble) $("intro-text").textContent = trouble;
} catch (error) {
  $("intro-text").textContent = error.message === "no key"
    ? "Открой «Волну» по полной ссылке: в ней ключ к твоим трекам."
    : "Не получилось загрузить треки. Обнови страницу.";
}

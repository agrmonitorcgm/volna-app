// Two ways to sound: 30-second previews on the page, or whole tracks in the Spotify app.
// Both tell the page about themselves through the same events:
//   change()        playing or paused        ended()        time for the next track
//   moved(track)    Spotify went on by itself                problem({text, link})
//   device(name)    where the music plays
import { art } from "./covers.js?v=63245780";
import { call, find, plain } from "./spotify.js?v=63245780";

export function previewPlayer(events) {
  const audio = new Audio();
  audio.preload = "auto";
  audio.onplay = audio.onpause = () => events.change();
  audio.onended = () => events.ended();
  const loaded = () => audio.hasAttribute("src");
  return {
    get playing() { return !audio.paused; },
    get progress() { return loaded() && audio.duration ? audio.currentTime / audio.duration : 0; },
    stop() { audio.pause(); audio.removeAttribute("src"); },
    async play(track, upcoming, stillWanted) {
      this.stop();
      const { preview, failed } = await art(track);
      if (!stillWanted()) return upcoming;
      if (preview) {
        audio.src = preview;
        audio.play().catch(() => events.change());
      } else {
        events.problem({ text: failed ? "Apple просит подождать минуту с отрывками." : "Для этого трека нет отрывка." });
      }
      return upcoming;
    },
    planChanged() {},
    toggle() { return loaded() ? (audio.paused ? audio.play().catch(() => events.change()) : audio.pause()) : false; },
  };
}

const LIST = 20;            // enough for more than an hour with the screen off
const LOOK_EVERY = 60_000;  // requests are counted: the page mostly keeps time itself, and looks when a track ends
const LATE = 10_000;
const LOOKUPS = 1;          // searches per start; the rest of the list comes from the nightly pool

/**
 * The device to play on: the one the page is opened on, unless a speaker, TV or car is in use.
 * From a phone the music never goes to a computer by itself: it may be in another room, or at work.
 */
export function pickDevice(devices, onPhone) {
  const personal = ["Smartphone", "Tablet", "Computer"];
  const usable = devices.filter((device) => device.id && !device.is_restricted && !(onPhone && device.type === "Computer"));
  const score = (device) => (device.is_active && !personal.includes(device.type) ? 8 : 0)
    + ((device.type === "Computer") !== onPhone && personal.includes(device.type) ? 4 : 0) + (device.is_active ? 2 : 0);
  return usable.sort((a, b) => score(b) - score(a))[0] || null;
}

export function spotifyPlayer(events, { onPhone = matchMedia("(pointer: coarse)").matches, clock = Date,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let sent = [], place = 0, playing = false, position = 0, at = 0, stale = false, asleep = false, timer = 0, ending = 0, retry = null;
  let startedAt = 0;
  const real = new Map(); // lengths told by Spotify: its version may be longer than the one in the pool
  let device = null, wished = null; // where it plays; where the user asked it to
  const now = () => (playing ? position + clock.now() - at : position);
  const track = () => sent[place];
  const length = () => real.get(track()?.uri) || track()?.length || 0;

  function mark(isPlaying, positionMs) {
    const changed = playing !== isPlaying;
    playing = isPlaying;
    position = positionMs;
    at = clock.now();
    clearTimeout(ending);
    if (playing && length()) {
      const left = length() - position;
      // A changed plan is sent just before the end; otherwise only look at what Spotify went on with.
      // Never look again at once: a track that runs over its expected end must not cause a storm of requests.
      if (stale) ending = setTimeout(() => events.ended(), Math.max(0, left - 1200));
      else ending = setTimeout(look, left > 0 ? Math.max(3000, left + 700) : LATE);
    }
    if (changed) events.change();
  }

  const same = (one, item) => one.uri === item.uri
    || (plain(one.title) === plain(item.name) && one.names.some((n) => item.artists.some((a) => plain(a.name) === plain(n))));

  async function findDevice() {
    const { devices } = await call("GET", "me/player/devices");
    device = devices.find(({ id }) => id && id === wished) || pickDevice(devices, onPhone);
    events.device(device?.name || "");
    return device;
  }

  /** Starts the list and makes sure that it really sounds: Spotify may agree and stay silent. */
  async function start(list, stillWanted) {
    const uris = list.map((one) => one.uri);
    const order = () => call("PUT", "me/player/play", { query: { device_id: device.id }, body: { uris, position_ms: 0 } });
    const sounds = async (pause) => {
      await wait(pause);
      if (!stillWanted()) return true;
      const state = await call("GET", "me/player");
      return !!state?.is_playing && !!state.item && list.some((one) => same(one, state.item));
    };
    // The device of the last start is tried first, without asking for the list.
    const awake = device && (playing || clock.now() - startedAt < 30 * 60_000);
    if (!awake && !(await findDevice())) return "asleep";
    if (!stillWanted()) return "";
    let refusal = null;
    await order().catch((error) => { if (![404, 502, 503].includes(error.status)) throw error; refusal = error; });
    if (!refusal && (await sounds(900))) return "";
    // Wake the device up, then ask once more.
    if (!(await findDevice())) return "asleep";
    await call("PUT", "me/player", { body: { device_ids: [device.id], play: false } }).catch(() => {});
    await wait(700);
    if (!stillWanted()) return "";
    await order().catch((error) => { if (![404, 502, 503].includes(error.status)) throw error; });
    return (await sounds(1500)) ? "" : "silent";
  }

  async function look() {
    clearTimeout(timer);
    if (asleep || !sent.length) return;
    try {
      const state = await call("GET", "me/player");
      if (state?.item) {
        if (state.device?.name) {
          device = state.device;
          events.device(device.name);
        }
        const index = sent.findIndex((one, n) => n >= place && same(one, state.item));
        if (index < 0) mark(false, 0); // something else is playing there: leave it alone
        else {
          const moved = index !== place;
          place = index;
          if (state.item.duration_ms) real.set(track().uri, state.item.duration_ms);
          mark(state.is_playing, state.progress_ms || 0);
          if (moved) events.moved(track(), sent.slice(place + 1));
        }
      } else mark(false, position);
    } catch { /* the next look may do better */ }
    clearTimeout(timer);
    if (!asleep && sent.length) timer = setTimeout(look, LOOK_EVERY);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      asleep = document.hidden;
      if (asleep) return clearTimeout(timer);
      if (retry) { const again = retry; retry = null; again(); } else look();
    });
  }

  return {
    get playing() { return playing; },
    get progress() { return length() ? Math.min(1, now() / length()) : 0; },
    stop() {
      clearTimeout(timer);
      clearTimeout(ending);
      if (playing) call("PUT", "me/player/pause").catch(() => {});
      sent = [];
      mark(false, 0);
    },
    /** Starts the track and hands Spotify the following ones. Resolves to those really handed over; null: not in Spotify. */
    async play(next, upcoming, stillWanted) {
      clearTimeout(timer);
      clearTimeout(ending);
      if (!(await find(next))) return null;
      const list = [next];
      let lookups = LOOKUPS;
      for (const one of upcoming) {
        if (list.length > LIST) break;
        if (one.uri === undefined && lookups-- <= 0) continue;
        if (await find(one).catch(() => null)) list.push(one);
      }
      if (!stillWanted()) return upcoming;
      const failed = (text, link) => {
        if (!stillWanted()) return;
        sent = []; // so that the play button starts this track, not the one before
        mark(false, 0);
        events.problem({ text, link });
      };
      try {
        const trouble = await start(list, stillWanted);
        if (!stillWanted()) return upcoming;
        if (trouble) {
          retry = () => events.retry();
          failed(trouble === "asleep"
            ? (onPhone ? "Spotify на телефоне спит. Открой его и вернись сюда." : "Spotify не запущен. Открой его и вернись сюда.")
            : `Spotify на «${device.name}» не откликается. Открой его там и вернись сюда.`, "https://open.spotify.com/");
          return list.slice(1);
        }
      } catch (error) {
        if (error.reason === "QUOTA_EXCEEDED") failed(`${error.message} Этот трек можно включить самому:`, `https://open.spotify.com/track/${next.uri.split(":")[2]}`);
        else failed(error.status === 403 ? `Spotify не разрешил включить: ${error.message}` : error.message);
        return list.slice(1);
      }
      sent = list;
      place = 0;
      stale = false;
      retry = null;
      startedAt = clock.now();
      mark(true, 0);
      timer = setTimeout(look, LOOK_EVERY);
      return list.slice(1);
    },
    async devices() {
      const { devices } = await call("GET", "me/player/devices");
      return devices.filter((one) => one.id && !one.is_restricted).map((one) => ({ id: one.id, name: one.name, on: one.id === device?.id }));
    },
    /** Moves the music to another device; false when nothing plays yet and it only remembers the choice. */
    async moveTo(one) {
      wished = one.id;
      device = one;
      events.device(one.name);
      if (sent.length) {
        await call("PUT", "me/player", { body: { device_ids: [one.id], play: playing } });
        timer = setTimeout(look, 1500);
      }
      return sent.length > 0;
    },
    planChanged() {
      if (!sent.length) return;
      stale = true;
      mark(playing, now());
    },
    toggle() {
      if (!sent.length) return false;
      const resume = !playing;
      mark(resume, now());
      call("PUT", resume ? "me/player/play" : "me/player/pause").catch((error) => { events.problem({ text: error.message }); look(); });
      return true;
    },
  };
}

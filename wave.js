// The wave in the browser: picks the next tracks from the nightly pool and learns from reactions.
// No page code here, so it can be tested on its own.

export const MOODS = {
  calm: { name: "Спокойное", energy: 0.25 },
  energetic: { name: "Энергичное", energy: 0.92 },
  happy: { name: "Весёлое", energy: 0.7, joy: 0.88 },
  sad: { name: "Грустное", energy: 0.32, joy: 0.15 },
  dark: { name: "Мрачное", energy: 0.78, joy: 0.13 },
};
export const ACTIVITIES = {
  work: { name: "Работаю", energy: 0.45, noVoice: true },
  run: { name: "Бегаю", energy: 0.9, bpm: [150, 180] },
  road: { name: "В дороге", energy: 0.72, joy: 0.6 },
  sleep: { name: "Засыпаю", energy: 0.1, joy: 0.25 },
};
export const CHARACTERS = {
  new: { name: "Новые артисты" },
  known: { name: "Знакомые артисты" },
  rare: { name: "Редкое" },
  popular: { name: "Известное" },
};
export const YEARS = {
  eighties: { name: "80-е и раньше", from: 0, to: 1989 },
  nineties: { name: "90-е", from: 1990, to: 1999 },
  zeros: { name: "2000-е", from: 2000, to: 2009 },
  tens: { name: "2010-е", from: 2010, to: 2019 },
  fresh: { name: "2020-е", from: 2020, to: 9999 },
};
// "tags" and "near" come from the suggestions under the player: genres, and artists to sound like.
export const NO_SETTINGS = { mood: null, activity: null, character: null, years: null, tags: [], near: [] };

const LEARNING = { like: 1, done: 0.25, skip: -0.35, dislike: -1.2 };

export function newState(saved) {
  return { tags: {}, artists: {}, roots: {}, banned: [], played: [], liked: [], ...saved };
}

/** Keeps liked tracks whole: tomorrow's pool will not have them. */
export function withFinds(state, byId) {
  const finds = {};
  for (const id of state.liked) {
    const track = byId.get(id) || state.finds?.[id];
    if (track) finds[id] = track;
  }
  return { ...state, finds };
}

/** Changes the taste after a reaction: like, done (heard to the end), skip or dislike. */
export function react(state, track, kind) {
  const step = LEARNING[kind];
  const add = (map, id, value) => ({ ...map, [id]: Math.max(-3, Math.min(3, (map[id] || 0) + value)) });
  let tags = state.tags;
  for (const tag of track.tags) tags = add(tags, tag, step * 0.5);
  const liked = state.liked.filter((id) => id !== track.id);
  return {
    ...state,
    tags,
    artists: add(state.artists, track.artistId, step),
    roots: add(state.roots, track.root, step * 0.3),
    banned: kind === "dislike" ? [...state.banned, track.id] : state.banned,
    liked: kind === "like" ? [...liked, track.id] : kind === "dislike" ? liked : state.liked,
  };
}

function bpmDistance(bpm, [low, high]) {
  const off = (value) => Math.max(0, low - value, value - high);
  return Math.min(off(bpm), off(bpm * 2), off(bpm / 2)) / 40; // half and double time feel alike
}

/** 0..1: how close the sound is to the chosen mood and activity. */
export function soundFit(track, settings) {
  const targets = [MOODS[settings.mood], ACTIVITIES[settings.activity]].filter(Boolean);
  return targets.reduce((fit, target) => {
    const gaps = [Math.abs(track.energy - target.energy)];
    if (target.joy !== undefined) gaps.push(Math.abs(track.joy - target.joy));
    if (target.bpm) gaps.push(bpmDistance(track.bpm, target.bpm));
    if (target.noVoice) gaps.push(track.voice > 0.5 ? 0.45 : 0);
    const distance = Math.sqrt(gaps.reduce((sum, gap) => sum + gap * gap, 0) / gaps.length);
    return fit * Math.exp(-((distance / 0.27) ** 2));
  }, 1);
}

/** near: {id, root, tags} of an artist; true for tracks of the same circle. */
export function soundsLike(track, near) {
  if (track.artistId === near.id || track.root === near.id) return true;
  return track.root === near.root && track.tags.filter((tag) => near.tags.includes(tag)).length >= 2;
}

export function allowed(track, state, settings) {
  if (state.banned.includes(track.id) || state.played.includes(track.id)) return false;
  if ((state.artists[track.artistId] || 0) <= -2.4) return false; // disliked twice: enough of this artist
  if (settings.character === "new" && track.known) return false;
  if (settings.character === "known" && !track.known) return false;
  if (settings.tags.length && !settings.tags.some((tag) => track.tags.includes(tag))) return false;
  if (settings.near.length && !settings.near.some((near) => soundsLike(track, near))) return false;
  const span = YEARS[settings.years];
  return !span || (track.year >= span.from && track.year <= span.to);
}

function appeal(track, state, settings, popularity) {
  const tags = track.tags.reduce((sum, tag) => sum + (state.tags[tag] || 0), 0) / Math.max(1, track.tags.length);
  const learned = Math.tanh(tags + 0.8 * (state.artists[track.artistId] || 0) + (state.roots[track.root] || 0));
  let value = 0.45 * track.score + 0.45 * learned;
  if (settings.character === "rare") value += 0.6 * (1 - popularity);
  if (settings.character === "popular") value += 0.6 * popularity;
  if (settings.mood || settings.activity) value += 1.1 * soundFit(track, settings) - (track.guess ? 0.15 : 0);
  return value;
}

/** The next tracks: best first, with artists and favourites taking turns. */
export function plan(tracks, state, settings, count, random = Math.random) {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const sizes = tracks.map((track) => track.listeners).sort((a, b) => a - b);
  const share = (track) => sizes.findIndex((size) => size >= track.listeners) / sizes.length;
  const options = tracks
    .filter((track) => allowed(track, state, settings))
    .map((track) => ({ track, value: appeal(track, state, settings, share(track)) + random(track) * 0.18 }));
  const recent = state.played.slice(-6).map((id) => byId.get(id)).filter(Boolean);
  const queue = [];
  while (queue.length < count && options.length) {
    const near = [...recent, ...queue].slice(-6);
    let best = 0, bestValue = -Infinity;
    options.forEach(({ track, value }, index) => {
      near.forEach((other, place) => {
        const closeness = (place + 1) / near.length; // the latest weigh most
        if (other.artistId === track.artistId) value -= 1.5 * closeness;
        else if (other.root === track.root) value -= 0.25 * closeness;
      });
      if (value > bestValue) [best, bestValue] = [index, value];
    });
    queue.push(options.splice(best, 1)[0].track);
  }
  return queue;
}

// -- suggestions ---------------------------------------------------------------

const ENOUGH = 8; // a direction with fewer tracks would end before it starts

/** Turns one suggestion on or off. */
export function toggle(settings, { kind, id, near }) {
  if (kind === "tags") {
    const tags = settings.tags.includes(id) ? settings.tags.filter((tag) => tag !== id) : [...settings.tags, id];
    return { ...settings, tags };
  }
  if (kind === "near") {
    const others = settings.near.filter((one) => one.id !== id);
    return { ...settings, near: others.length < settings.near.length ? others : [...others, near] };
  }
  return { ...settings, [kind]: settings[kind] === id ? null : id };
}

export function isOn(settings, { kind, id }) {
  if (kind === "tags") return settings.tags.includes(id);
  if (kind === "near") return settings.near.some((one) => one.id === id);
  return settings[kind] === id;
}

/** What is switched on now, as suggestions, so that it can be switched off in the same place. */
export function chosen(settings) {
  const named = [["activity", ACTIVITIES], ["mood", MOODS], ["character", CHARACTERS], ["years", YEARS]]
    .filter(([kind, options]) => options[settings[kind]])
    .map(([kind, options]) => ({ kind, id: settings[kind], name: options[settings[kind]].name }));
  return [...named, ...settings.tags.map((id) => ({ kind: "tags", id, name: id })),
    ...settings.near.map((near) => ({ kind: "near", id: near.id, name: `как ${near.name}`, near }))];
}

/** A random mix of directions: artists like the one playing, genres, moods, years. */
export function suggest(tracks, state, settings, current, count, random = Math.random) {
  const shuffle = (list) => list.map((item) => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
  const on = chosen(settings);
  const leadsSomewhere = (item) => {
    if (isOn(settings, item)) return false;
    const after = toggle(settings, item);
    const left = tracks.filter((track) => allowed(track, state, after) && soundFit(track, after) > 0.35);
    return left.length >= ENOUGH;
  };

  const artists = new Map();
  for (const track of tracks) {
    if (track.names.length === 1 && !artists.has(track.artistId)) {
      artists.set(track.artistId, { id: track.artistId, name: track.artist, root: track.root, tags: track.tags });
    }
    if (track.rootName && !artists.has(track.root)) {
      artists.set(track.root, { id: track.root, name: track.rootName, root: track.root, tags: [] });
    }
  }
  const asNear = (near) => ({ kind: "near", id: near.id, name: `как ${near.name}`, near });
  const others = shuffle([...artists.values()].filter((near) => near.id !== current?.artistId));
  const kin = others.filter((near) => current && soundsLike(current, near));
  const genres = shuffle([...new Set(tracks.flatMap((track) => track.tags))]).map((id) => ({ kind: "tags", id, name: id }));
  const own = genres.filter(({ id }) => current?.tags.includes(id));
  const named = (kind, options) => shuffle(Object.entries(options)).map(([id, { name }]) => ({ kind, id, name }));

  const room = Math.max(4, count - on.length), picked = [];
  const take = (list, amount) => {
    for (const item of list) {
      if (amount <= 0 || picked.length >= room) return;
      if (picked.some((one) => one.kind === item.kind && one.id === item.id) || !leadsSomewhere(item)) continue;
      picked.push(item);
      amount--;
    }
  };
  take(kin.map(asNear), 2);
  take(own, 1);
  take(named("mood", MOODS), 1);
  take(named("years", YEARS), 1);
  take(genres, 2);
  take(others.map(asNear), 1);
  take(shuffle([...named("activity", ACTIVITIES), ...named("character", CHARACTERS)]), 1);
  take(shuffle([...others.slice(0, 8).map(asNear), ...genres.slice(0, 8), ...named("mood", MOODS), ...named("years", YEARS)]), room);
  return [...on, ...shuffle(picked)];
}

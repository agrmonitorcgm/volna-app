// The nightly pool lies on a public page, so it is locked. The key comes in the address after "#k="
// and never leaves the browser: that part of an address is not sent to any server.
const KEY = "volna.key.1";
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export function rememberKey() {
  const given = new URLSearchParams(location.hash.slice(1)).get("k");
  let key = given;
  try {
    if (given) localStorage.setItem(KEY, given);
    key ||= localStorage.getItem(KEY);
  } catch { /* private window */ }
  // Kept in the address, because an icon on the iPhone home screen starts with an empty storage.
  history.replaceState(null, "", location.pathname + (key ? `#k=${key}` : ""));
  return key;
}

export async function unlock(sealed, key) {
  const secret = await crypto.subtle.importKey("raw", bytes(key), "AES-GCM", false, ["decrypt"]);
  const packed = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12) }, secret, sealed.slice(12));
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

export async function loadPool(key) {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname) && !key;
  if (!local && !key) throw new Error("no key");
  const response = await fetch(local ? "pool.json" : "pool.enc", { cache: "no-cache" });
  if (!response.ok) throw new Error(`pool ${response.status}`);
  return local ? response.json() : unlock(await response.arrayBuffer(), key);
}

// Input checks for the Worker. Pure functions, so Node can test them.
import { b64urlDecode } from "./webpush.js";

export const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
export const MAX_BODY_BYTES = 4096;

// Push services we send to. Anything else is refused, so the Worker
// cannot be used to send requests to other sites.
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// extraHosts: "host:port" values allowed over http, for local tests only.
export function checkEndpoint(endpoint, extraHosts = []) {
  if (typeof endpoint !== "string" || endpoint.length > 1024) return false;
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.username || url.password) return false;
  if (url.protocol === "https:" && !url.port && PUSH_HOSTS.some((re) => re.test(url.hostname))) return true;
  return extraHosts.includes(url.host);
}

function keyLength(text) {
  try { return b64urlDecode(text).length; } catch { return -1; }
}

function shortText(v, max) {
  return typeof v === "string" && v.length > 0 && v.length <= max;
}

export const isId = (id) => typeof id === "string" && UUID.test(id);

// Checks a /schedule body. Returns { ok: true, job } or { ok: false, error }.
export function checkSchedule(body, extraHosts = []) {
  if (!body || typeof body !== "object") return { ok: false, error: "bad-json" };
  const { id, subscription: sub, delayMs, title, text } = body;
  if (!isId(id)) return { ok: false, error: "bad-id" };
  if (!sub || typeof sub !== "object" || !sub.keys) return { ok: false, error: "bad-subscription" };
  if (!checkEndpoint(sub.endpoint, extraHosts)) return { ok: false, error: "bad-endpoint" };
  const p256dh = sub.keys.p256dh, auth = sub.keys.auth;
  if (typeof p256dh !== "string" || keyLength(p256dh) !== 65) return { ok: false, error: "bad-keys" };
  if (typeof auth !== "string" || keyLength(auth) !== 16) return { ok: false, error: "bad-keys" };
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS) return { ok: false, error: "bad-delay" };
  if (!shortText(title, 80) || !shortText(text, 200)) return { ok: false, error: "bad-text" };
  return {
    ok: true,
    job: { subscription: { endpoint: sub.endpoint, keys: { p256dh, auth } }, delayMs, title, text },
  };
}

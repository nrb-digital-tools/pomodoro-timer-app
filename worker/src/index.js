// Pomodoro push server (Cloudflare Worker).
//   POST /schedule {id, subscription, delayMs, title, text}  -> send one push after delayMs
//   POST /cancel   {id}                                       -> cancel the pending push
// Each device (id) has one Durable Object that holds at most one pending push
// and an alarm (a timer) for it. A second Durable Object counts requests per day.
import { DurableObject } from "cloudflare:workers";
import { sendPush } from "./webpush.js";
import { checkSchedule, isId, MAX_BODY_BYTES } from "./validate.js";

// A push that is more than this late is dropped (the user has moved on).
const MAX_LATE_MS = 10 * 60 * 1000;

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function secondsToUtcMidnight(now = Date.now()) {
  const d = new Date(now);
  return Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now) / 1000);
}

// One pending push for one device.
export class PushTimer extends DurableObject {
  async schedule(job) {
    const at = Date.now() + job.delayMs;
    await this.ctx.storage.put("job", { ...job, at });
    await this.ctx.storage.setAlarm(at);
  }

  async cancel() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm() {
    const job = await this.ctx.storage.get("job");
    if (!job) return;
    if (Date.now() - job.at > MAX_LATE_MS) { await this.cancel(); return; }
    const res = await sendPush(job.subscription, { title: job.title, body: job.text }, {
      subject: this.env.VAPID_SUBJECT,
      publicKey: this.env.VAPID_PUBLIC_KEY,
      privateKey: this.env.VAPID_PRIVATE_KEY,
    });
    if (res.status >= 500 || res.status === 429) {
      // Throwing makes Cloudflare run the alarm again later (a few retries).
      throw new Error(`push service ${res.status}`);
    }
    if (!res.ok) console.log(`push refused: ${res.status} ${await res.text().catch(() => "")}`);
    // Sent, or refused for good (for example 404/410: the subscription is gone).
    // Either way, keep nothing.
    await this.cancel();
  }
}

// Daily request counts: per IP address (stored as a hash) and in total.
export class Limiter extends DurableObject {
  async hit(ipHash, perIp, total) {
    const day = utcDay();
    if ((await this.ctx.storage.get("day")) !== day) {
      await this.ctx.storage.deleteAll(); // a new day: forget yesterday
      await this.ctx.storage.put("day", day);
    }
    const all = (await this.ctx.storage.get("all")) || 0;
    const mine = ipHash ? (await this.ctx.storage.get(`ip:${ipHash}`)) || 0 : 0;
    if (all >= total) return { ok: false, reason: "total" };
    if (ipHash && mine >= perIp) return { ok: false, reason: "ip" };
    const put = { all: all + 1 };
    if (ipHash) put[`ip:${ipHash}`] = mine + 1;
    await this.ctx.storage.put(put);
    return { ok: true };
  }
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(data, status, cors, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors, ...extra },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowed = env.ALLOWED_ORIGIN.split(",").map((s) => s.trim());
    const cors = origin && allowed.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": "Retry-After", Vary: "Origin" }
      : {};

    if (request.method === "OPTIONS") {
      if (!cors["Access-Control-Allow-Origin"]) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" },
      });
    }
    if (request.method !== "POST" || !["/schedule", "/cancel"].includes(url.pathname)) {
      return json({ error: "not-found" }, 404, cors);
    }
    // Browsers always send Origin. Refuse other web sites.
    if (origin && !cors["Access-Control-Allow-Origin"]) return json({ error: "bad-origin" }, 403, cors);

    // Read the body with a size limit.
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: "too-big" }, 413, cors);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "bad-json" }, 400, cors); }

    // Daily limits. Cancel counts only toward the total, so a busy IP can always cancel.
    const ip = request.headers.get("CF-Connecting-IP") || "";
    const ipHash = url.pathname === "/schedule" && ip ? (await sha256Hex(`pomodoro:${ip}`)).slice(0, 32) : "";
    const limiter = env.LIMITER.get(env.LIMITER.idFromName("global"));
    const gate = await limiter.hit(ipHash, Number(env.PER_IP_DAILY), Number(env.TOTAL_DAILY));
    if (!gate.ok) {
      return json({ error: "daily-limit", reason: gate.reason }, 429, cors, { "Retry-After": String(secondsToUtcMidnight()) });
    }

    if (url.pathname === "/cancel") {
      if (!isId(body.id)) return json({ error: "bad-id" }, 400, cors);
      await env.TIMERS.get(env.TIMERS.idFromName(body.id)).cancel();
      return json({ ok: true }, 200, cors);
    }

    const extraHosts = (env.TEST_PUSH_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const check = checkSchedule(body, extraHosts);
    if (!check.ok) return json({ error: check.error }, 400, cors);
    await env.TIMERS.get(env.TIMERS.idFromName(body.id)).schedule(check.job);
    return json({ ok: true }, 200, cors);
  },
};

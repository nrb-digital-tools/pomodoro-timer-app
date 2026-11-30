// The UI. All timer rules are in logic.js; this file draws the state,
// saves it, and plays the alarm.
import * as L from "./logic.js";
import { VERSES } from "./verses.js";
import { PUSH_URL, VAPID_PUBLIC_KEY } from "./push-config.js";

const STATE_KEY = "pomodoro-state-v1";
const PREFS_KEY = "pomodoro-prefs-v1";
const PUSH_KEY = "pomodoro-push-v1";
const FIELDS = ["hours", "work", "shortBreak", "longBreak", "interval"];

const $ = (id) => document.getElementById(id);
const els = {
  sessionLabel: $("session-label"),
  timer: $("timer"),
  sessionPct: $("session-pct"),
  sessionBar: $("session-bar"),
  overallPct: $("overall-pct"),
  overallBar: $("overall-bar"),
  statusMsg: $("status-msg"),
  endTime: $("end-time"),
  start: $("start-btn"),
  reset: $("reset-btn"),
  next: $("next-btn"),
  sound: $("sound-input"),
  awake: $("awake-input"),
  awakeHint: $("awake-hint"),
  notify: $("notify-input"),
  notifyHint: $("notify-hint"),
  verseCard: $("verse-card"),
  verseText: $("verse-text"),
  verseRef: $("verse-ref"),
  setup: $("setup"),
  setupToggle: $("setup-toggle"),
  form: $("setup-form"),
  planList: $("plan-list"),
  planEmpty: $("plan-empty"),
  themeBtn: $("theme-btn"),
  themeText: $("theme-text"),
  installHint: $("install-hint"),
  saveMsg: $("save-msg"),
};

// ---------- storage (it can fail in private mode, so wrap it) ----------
function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not saved */ }
}

let state = L.restoreState(load(STATE_KEY));
const prefs = { theme: "system", sound: true, keepAwake: false, notify: false, ...(load(PREFS_KEY) || {}) };
prefs.presets = L.restorePresets(prefs.presets);

function setState(next) {
  if (next === state) return;
  state = next;
  store(STATE_KEY, state);
  syncAlarm();
  syncWakeLock();
  syncPush();
  render();
}

// ---------- alarm ----------
// An <audio> element plays even when the iPhone is on silent. The cost: it
// pauses other music and shows in the media player. (Web Audio with the
// "ambient" session mixed with music, but it was muted on silent.)
const alarm = new Audio("alarm.wav");
alarm.loop = true;
alarm.preload = "auto";
let audioUnlocked = false;

const alarmWanted = () => state.status === "ended" && prefs.sound;

// The alarm loops while a block has ended, unless the Sound switch is off.
function syncAlarm() {
  const want = alarmWanted();
  document.body.dataset.alarm = want ? "on" : "off";
  if (want && alarm.paused) {
    alarm.currentTime = 0;
    alarm.play().catch(() => { /* the browser needs a tap first */ });
  } else if (!want && !alarm.paused) {
    alarm.pause();
    alarm.currentTime = 0;
  }
}

// iPhone plays sound only after a tap. Play once with no volume on the first tap.
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  if (alarmWanted()) { syncAlarm(); return; }
  alarm.muted = true;
  alarm.play().then(() => {
    if (!alarmWanted()) { alarm.pause(); alarm.currentTime = 0; }
    alarm.muted = false;
  }).catch(() => { alarm.muted = false; audioUnlocked = false; });
}
document.addEventListener("pointerdown", unlockAudio, true);
document.addEventListener("keydown", unlockAudio, true);

// ---------- keep screen on (Screen Wake Lock API) ----------
let wakeLock = null;
const wakeSupported = "wakeLock" in navigator;

async function syncWakeLock() {
  const want = prefs.keepAwake && wakeSupported && document.visibilityState === "visible" &&
    (state.status === "running" || state.status === "ended");
  if (want && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch { wakeLock = null; }
  } else if (!want && wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    lock.release().catch(() => {});
  }
}

// ---------- push notifications ----------
// The push server (worker/) sends a notification when a block ends, also when
// the phone is locked. The app tells it "send in N ms" when a block runs, and
// "cancel" when the block stops early. See README.md.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
// id: a random id for this device. sentKey: "index:endAt" of the push the server
// holds, or null. blockedUntil: the daily limit was reached; wait until this time.
const push = { id: null, sentKey: null, blockedUntil: 0, ...(load(PUSH_KEY) || {}) };
if (!push.id) { push.id = crypto.randomUUID(); store(PUSH_KEY, push); }
let pushRetryAt = 0; // after a network error, wait before the next try
let pushError = "";
let pushBusy = false;
let pushAgain = false;

function b64urlToBytes(text) {
  const s = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

async function getSubscription() {
  const reg = await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription()) ||
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(VAPID_PUBLIC_KEY) });
}

async function callPush(path, body) {
  const res = await fetch(PUSH_URL.replace(/\/$/, "") + path, {
    method: "POST",
    // A plain-text body makes this a "simple" request: the browser does not
    // send an extra OPTIONS (preflight) request first.
    body: JSON.stringify({ id: push.id, ...body }),
  });
  if (res.status === 429) {
    const secs = Number(res.headers.get("Retry-After")) || 3600;
    push.blockedUntil = Date.now() + secs * 1000;
    store(PUSH_KEY, push);
    throw new Error("daily-limit");
  }
  if (!res.ok) throw new Error(`server ${res.status}`);
}

// The push the server should hold now, as a key, or null for none.
const wantedPush = () => (prefs.notify && state.status === "running" ? `${state.index}:${state.endAt}` : null);

function pushPending() {
  if (!PUSH_URL || !pushSupported) return false;
  const now = Date.now();
  // A push whose time has passed was sent already. There is nothing to cancel.
  if (push.sentKey && Number(push.sentKey.split(":")[1]) <= now && wantedPush() !== push.sentKey) {
    push.sentKey = null;
    store(PUSH_KEY, push);
  }
  return wantedPush() !== push.sentKey && now >= push.blockedUntil && now >= pushRetryAt;
}

async function syncPushOnce() {
  if (!pushPending()) return;
  const want = wantedPush();
  try {
    if (want) {
      const msg = L.pushMessage(state);
      const sub = await getSubscription();
      await callPush("/schedule", {
        subscription: sub.toJSON(),
        delayMs: Math.max(0, Math.round(state.endAt - Date.now())),
        title: msg.title,
        text: msg.text,
      });
    } else {
      await callPush("/cancel", {});
    }
    push.sentKey = want;
    store(PUSH_KEY, push);
    pushError = "";
  } catch (e) {
    pushError = e.message === "daily-limit" ? "" : "Could not reach the notification server. The app will try again.";
    pushRetryAt = Date.now() + 30 * 1000;
  }
  renderNotify();
}

// Runs one call at a time. A change during a call runs again after it.
async function syncPush() {
  if (pushBusy) { pushAgain = true; return; }
  pushBusy = true;
  try {
    do { pushAgain = false; await syncPushOnce(); } while (pushAgain);
  } finally { pushBusy = false; }
}

function renderNotify() {
  let hint = "";
  let disabled = false;
  if (!PUSH_URL) { hint = "Notifications are not set up yet."; disabled = true; }
  else if (!pushSupported && isIOS && !standalone) { hint = "For notifications, add this app to the Home Screen and open it from there."; disabled = true; }
  else if (!pushSupported) { hint = "This browser cannot show notifications."; disabled = true; }
  else if (Notification.permission === "denied") {
    hint = isIOS ? "Notifications are blocked. Allow them in Settings → Notifications → Pomodoro." : "Notifications are blocked. Allow them in the browser site settings.";
  } else if (prefs.notify && Date.now() < push.blockedUntil) {
    hint = `Daily notification limit reached. Notifications start again at ${L.formatClock(new Date(push.blockedUntil))}.`;
  } else if (prefs.notify && pushError) hint = pushError;
  else if (prefs.notify) hint = "You get a notification when each block ends, also when the screen is locked.";
  els.notify.disabled = disabled;
  els.notify.checked = prefs.notify && !disabled;
  els.notifyHint.textContent = hint;
  els.notifyHint.hidden = !hint;
}

els.notify.addEventListener("change", async () => {
  if (els.notify.checked) {
    try {
      // Ask from the tap: iPhone only shows the question after a tap.
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error(perm);
      await getSubscription();
      prefs.notify = true;
    } catch {
      prefs.notify = false;
    }
  } else {
    prefs.notify = false;
  }
  store(PREFS_KEY, prefs);
  pushRetryAt = 0;
  pushError = "";
  renderNotify();
  syncPush();
});

// ---------- theme ----------
const THEMES = ["system", "light", "dark"];
const THEME_TEXT = { system: "Auto", light: "Light", dark: "Dark" };

function applyTheme() {
  const root = document.documentElement;
  if (prefs.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = prefs.theme;
  els.themeText.textContent = THEME_TEXT[prefs.theme];
  els.themeBtn.setAttribute("aria-label", `Theme: ${THEME_TEXT[prefs.theme]}. Tap to change.`);
  // The browser bar color follows the page background.
  const bg = getComputedStyle(document.body).backgroundColor;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    if (prefs.theme === "system") m.setAttribute("content", m.media.includes("dark") ? "#14110F" : "#F3EBDD");
    else m.setAttribute("content", bg);
  });
}

// ---------- form ----------
function readForm() {
  const out = {};
  for (const f of FIELDS) out[f] = $(`f-${f}`).value;
  return out;
}
function fillForm(settings) {
  for (const f of FIELDS) $(`f-${f}`).value = settings[f] ?? L.DEFAULT_SETTINGS[f];
}
function showErrors(errors) {
  for (const f of FIELDS) {
    const input = $(`f-${f}`);
    const msg = errors[f] || "";
    $(`e-${f}`).textContent = msg;
    if (msg) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", `e-${f}`);
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }
  const first = FIELDS.find((f) => errors[f]);
  if (first) $(`f-${first}`).focus();
}
function setSetupOpen(open) {
  els.setup.classList.toggle("collapsed", !open);
  els.setupToggle.setAttribute("aria-expanded", String(open));
  els.setupToggle.textContent = open ? "Hide settings" : "Edit settings";
}

// ---------- drawing ----------
let planKey = "";

function renderPlan() {
  const key = JSON.stringify([state.schedule, state.index]);
  if (key === planKey) return;
  planKey = key;
  els.planList.replaceChildren(...state.schedule.map(([type, mins], i) => {
    const li = document.createElement("li");
    li.dataset.type = type;
    if (i < state.index) li.className = "done";
    if (i === state.index) { li.className = "current"; li.setAttribute("aria-current", "step"); }
    const name = document.createElement("span");
    name.className = "name";
    name.innerHTML = '<span class="dot" aria-hidden="true"></span>';
    name.append(type);
    const dur = document.createElement("span");
    dur.className = "dur";
    dur.textContent = `${mins} min`;
    li.append(name, dur);
    return li;
  }));
  els.planEmpty.hidden = state.schedule.length > 0;
}

function setRing(bar, pct) {
  bar.style.strokeDashoffset = String(100 - Math.max(0, Math.min(100, pct)));
  bar.style.opacity = pct > 0 ? "1" : "0"; // a round line end shows a dot at 0%
}

function render() {
  const now = Date.now();
  const s = state.status;
  const block = state.schedule[state.index];
  const type = block && s !== "done" ? block[0] : "none";
  document.body.dataset.type = type;
  document.body.dataset.status = s;

  const secs = L.remainingSeconds(state, now);
  let label, time;
  if (s === "empty") { label = "No plan yet"; time = "00:00"; }
  else if (s === "done") { label = "All sessions done"; time = "Done"; }
  else if (s === "ended") { label = `${type} Done`; time = "Session Ended!"; }
  else { label = type; time = L.formatTime(secs); }
  els.sessionLabel.textContent = label;
  els.timer.textContent = time;
  els.timer.classList.toggle("long", s === "ended");

  const sp = L.sessionProgress(state, now);
  const op = L.overallProgress(state, now);
  els.sessionPct.textContent = `${Math.floor(sp)}%`;
  els.overallPct.textContent = `${Math.floor(op)}%`;
  setRing(els.sessionBar, sp);
  setRing(els.overallBar, op);

  els.statusMsg.textContent =
    s === "paused" ? "Paused" :
    s === "ended" ? "Tap Next Session to go on." : "";
  els.endTime.textContent =
    s === "empty" || s === "done" ? "" : `Expected end: ${L.formatClock(L.expectedEnd(state, now))}`;

  els.start.textContent = s === "running" ? "Pause" : "Start";
  els.start.disabled = !["idle", "running", "paused"].includes(s);
  els.reset.disabled = s === "empty";
  els.next.textContent = s === "ended" ? "Next Session" : "Skip Session";
  els.next.disabled = s === "empty" || s === "done";

  const verse = type !== "none" ? L.verseFor(VERSES, type, state.index) : null;
  els.verseCard.hidden = !verse;
  if (verse && els.verseRef.textContent !== verse.ref) {
    els.verseText.textContent = verse.text;
    els.verseRef.textContent = verse.ref;
  }

  renderPlan();
  document.title = s === "running" ? `${time} · ${type}` : s === "ended" ? `${type} Done!` : "Pomodoro";
}

// ---------- events ----------
els.start.addEventListener("click", () => setState(L.toggle(state, Date.now())));
els.reset.addEventListener("click", () => setState(L.reset(state)));
els.next.addEventListener("click", () => setState(L.next(state, Date.now())));

// Makes a plan from the form. Used by Generate Plan and by the presets.
function generate() {
  const settings = readForm();
  const { state: next, errors } = L.generatePlan(state, settings);
  showErrors(errors);
  if (Object.keys(errors).length) return;
  if (!next.schedule.length) showErrors({ hours: "Not enough time for one work block." });
  planKey = "";
  setState(next);
  if (next.schedule.length && !matchMedia("(min-width: 900px)").matches) setSetupOpen(false);
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  generate();
});

// ---------- presets ----------
function renderPresets() {
  for (const [key, p] of Object.entries(prefs.presets)) {
    $(`sum-${key}`).textContent = L.presetSummary(p.settings);
  }
}

document.querySelectorAll("[data-preset]").forEach((btn) => btn.addEventListener("click", () => {
  const p = prefs.presets[btn.dataset.preset];
  const busy = ["running", "paused", "ended"].includes(state.status);
  if (busy && !confirm(`Replace the current plan with ${p.label}?`)) return;
  fillForm(p.settings);
  state = { ...state, settings: readForm() };
  generate();
}));

let saveMsgTimer = 0;
document.querySelectorAll("[data-save]").forEach((btn) => btn.addEventListener("click", () => {
  const key = btn.dataset.save;
  const settings = Object.fromEntries(Object.entries(readForm()).map(([k, v]) => [k, v.trim()]));
  const check = L.validateInputs(settings);
  showErrors(check.errors);
  clearTimeout(saveMsgTimer);
  if (!check.ok) { els.saveMsg.textContent = ""; return; }
  prefs.presets[key] = { ...prefs.presets[key], settings };
  store(PREFS_KEY, prefs);
  renderPresets();
  els.saveMsg.textContent = `Saved as ${prefs.presets[key].label}.`;
  saveMsgTimer = setTimeout(() => { els.saveMsg.textContent = ""; }, 3000);
}));

// Keep the typed values, even before Generate Plan.
els.form.addEventListener("input", () => {
  state = { ...state, settings: readForm() };
  store(STATE_KEY, state);
});

els.setupToggle.addEventListener("click", () => setSetupOpen(els.setup.classList.contains("collapsed")));

els.themeBtn.addEventListener("click", () => {
  prefs.theme = THEMES[(THEMES.indexOf(prefs.theme) + 1) % THEMES.length];
  store(PREFS_KEY, prefs);
  applyTheme();
});

els.sound.addEventListener("change", () => {
  prefs.sound = els.sound.checked;
  store(PREFS_KEY, prefs);
  syncAlarm();
});

els.awake.addEventListener("change", () => {
  prefs.keepAwake = els.awake.checked;
  store(PREFS_KEY, prefs);
  syncWakeLock();
});

function loop() {
  const next = L.tick(state, Date.now());
  if (next !== state) setState(next);
  else render();
  if (pushPending()) syncPush(); // retries after an error, and clears sent pushes
}

document.addEventListener("visibilitychange", () => {
  loop();
  syncWakeLock();
});

// ---------- start ----------
fillForm(state.settings);
setSetupOpen(state.schedule.length === 0);
els.sound.checked = prefs.sound;
els.awake.checked = prefs.keepAwake && wakeSupported;
if (!wakeSupported) {
  els.awake.disabled = true;
  els.awakeHint.textContent = "This browser cannot keep the screen on. The alarm plays only while this app is open.";
}
els.installHint.hidden = !(isIOS && !standalone);

applyTheme();
renderPresets();
renderNotify();
syncAlarm();
render();
setInterval(loop, 250);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

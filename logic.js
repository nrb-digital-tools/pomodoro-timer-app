// Pure logic for the Pomodoro timer. No browser code here, so Node can test it.
// The timer state is a plain object. Each action returns a new state.

export const DEFAULT_SETTINGS = {
  hours: "2",
  work: "25",
  shortBreak: "5",
  longBreak: "20",
  interval: "4",
};

// Port of calculate_pomodoro_schedule() in pomo.py. Keep the two the same.
// Returns a list of [type, minutes] pairs. Type is "Work", "Break" or "Rest".
export function calculateSchedule(totalMinutes, work = 25, shortBreak = 5, longBreak = 20, interval = 4) {
  // The Python version hangs on work <= 0 and crashes on interval == 0.
  if (!(work > 0) || !(interval > 0)) return [];
  const schedule = [];
  let sessionCount = 0;
  while (totalMinutes >= work) {
    sessionCount += 1;
    schedule.push(["Work", work]);
    totalMinutes -= work;
    const isRest = sessionCount % interval === 0;
    const breakTime = isRest ? longBreak : shortBreak;
    if (totalMinutes >= breakTime) {
      schedule.push([isRest ? "Rest" : "Break", breakTime]);
      totalMinutes -= breakTime;
    } else {
      break;
    }
  }
  return schedule;
}

// One-tap plans. The user can change them in the app (saved on the device).
export const DEFAULT_PRESETS = {
  writing: { label: "Writing", settings: { hours: "3", work: "25", shortBreak: "5", longBreak: "20", interval: "3" } },
  coding: { label: "Coding", settings: { hours: "3", work: "50", shortBreak: "10", longBreak: "20", interval: "3" } },
};

// Short text for a preset button: "3 h · 25 / 5 / 20 · rest every 3".
export function presetSummary(s) {
  return `${s.hours} h · ${s.work} / ${s.shortBreak} / ${s.longBreak} · rest every ${s.interval}`;
}

// Saved presets merged with the defaults. A bad saved value falls back.
export function restorePresets(saved) {
  const out = {};
  for (const [key, def] of Object.entries(DEFAULT_PRESETS)) {
    const s = saved && saved[key] && saved[key].settings;
    const ok = s && validateInputs(s).ok;
    out[key] = { label: def.label, settings: ok ? { ...s } : { ...def.settings } };
  }
  return out;
}

const FIELDS = [
  { key: "hours", label: "Total hours", min: 0.1, max: 24, integer: false },
  { key: "work", label: "Work", min: 1, max: 600, integer: true },
  { key: "shortBreak", label: "Short break", min: 1, max: 600, integer: true },
  { key: "longBreak", label: "Rest", min: 1, max: 600, integer: true },
  { key: "interval", label: "Sessions before rest", min: 1, max: 100, integer: true },
];

// Checks the text from the form. Returns { ok, values, errors }.
// errors maps a field key to a message.
export function validateInputs(raw) {
  const values = {};
  const errors = {};
  for (const f of FIELDS) {
    const text = String(raw[f.key] ?? "").trim();
    const n = Number(text);
    if (text === "" || !Number.isFinite(n)) {
      errors[f.key] = `${f.label} must be a number.`;
    } else if (f.integer && !Number.isInteger(n)) {
      errors[f.key] = `${f.label} must be a whole number.`;
    } else if (n < f.min || n > f.max) {
      errors[f.key] = `${f.label} must be from ${f.min} to ${f.max}.`;
    } else {
      values[f.key] = n;
    }
  }
  return { ok: Object.keys(errors).length === 0, values, errors };
}

// Status values:
//   idle    - a block is ready, not started
//   running - counting down to endAt
//   paused  - stopped part way, remainingMs is kept
//   ended   - the block reached 0; the alarm plays until the user acts
//   done    - all blocks are complete
//   empty   - no plan
export function initialState(settings = DEFAULT_SETTINGS) {
  return { settings: { ...settings }, schedule: [], index: 0, status: "empty", endAt: null, remainingMs: 0 };
}

function blockMs(state, index = state.index) {
  return state.schedule[index][1] * 60 * 1000;
}

export function generatePlan(state, settings) {
  const check = validateInputs(settings);
  if (!check.ok) return { state, errors: check.errors };
  const v = check.values;
  const schedule = calculateSchedule(Math.trunc(v.hours * 60), v.work, v.shortBreak, v.longBreak, v.interval);
  const next = { ...initialState(settings), schedule };
  if (schedule.length) {
    next.status = "idle";
    next.remainingMs = blockMs(next, 0);
  }
  return { state: next, errors: {} };
}

export function remainingMs(state, now) {
  if (state.status === "running") return Math.max(0, state.endAt - now);
  if (state.status === "ended" || state.status === "done") return 0;
  return state.remainingMs;
}

export function remainingSeconds(state, now) {
  return Math.ceil(remainingMs(state, now) / 1000);
}

export function start(state, now) {
  if (state.status !== "idle" && state.status !== "paused") return state;
  return { ...state, status: "running", endAt: now + state.remainingMs };
}

export function pause(state, now) {
  if (state.status !== "running") return state;
  return { ...state, status: "paused", remainingMs: remainingMs(state, now), endAt: null };
}

export function toggle(state, now) {
  return state.status === "running" ? pause(state, now) : start(state, now);
}

// Moves a running block to "ended" when its time is up.
export function tick(state, now) {
  if (state.status === "running" && now >= state.endAt) {
    return { ...state, status: "ended", endAt: null, remainingMs: 0 };
  }
  return state;
}

// Restarts the current block (not running). In "done", restarts the whole plan.
export function reset(state) {
  if (state.status === "empty") return state;
  if (state.status === "done") {
    return { ...state, index: 0, status: "idle", endAt: null, remainingMs: blockMs(state, 0) };
  }
  return { ...state, status: "idle", endAt: null, remainingMs: blockMs(state) };
}

// "Skip Session" and "Next Session": go to the next block and start it at once,
// as pomo.py does. After the last block, the status is "done".
export function next(state, now) {
  if (state.status === "empty" || state.status === "done") return state;
  const index = state.index + 1;
  if (index >= state.schedule.length) {
    return { ...state, index: state.schedule.length, status: "done", endAt: null, remainingMs: 0 };
  }
  const ms = blockMs(state, index);
  return { ...state, index, status: "running", endAt: now + ms, remainingMs: ms };
}

// Percent of the current block that is complete (0-100).
export function sessionProgress(state, now) {
  if (state.status === "empty") return 0;
  if (state.status === "done") return 100;
  return (1 - remainingMs(state, now) / blockMs(state)) * 100;
}

// Percent of the whole plan that is complete (0-100).
export function overallProgress(state, now) {
  const total = state.schedule.reduce((sum, [, m]) => sum + m, 0) * 60 * 1000;
  if (!total) return 0;
  if (state.status === "done") return 100;
  let complete = 0;
  for (let i = 0; i < state.index; i++) complete += blockMs(state, i);
  complete += blockMs(state) - remainingMs(state, now);
  return (complete / total) * 100;
}

// The time the plan ends if the user starts each block at once.
export function expectedEnd(state, now) {
  let ms = remainingMs(state, now);
  for (let i = state.index + 1; i < state.schedule.length; i++) ms += blockMs(state, i);
  return new Date(now + ms);
}

// 125 -> "02:05". Minutes can go past 99, as in pomo.py.
export function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// 24-hour time, as strftime('%H:%M'): "15:05", "00:07".
export function formatClock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// The notification for the end of the current block: { title, text }.
export function pushMessage(state) {
  const block = state.schedule[state.index];
  if (!block) return null;
  const [type] = block;
  const next = state.schedule[state.index + 1];
  if (!next) return { title: "All sessions done", text: `${type} done. Your plan is complete.` };
  const [nType, nMin] = next;
  const text =
    nType === "Work" ? `Time to work for ${nMin} min.` :
    nType === "Rest" ? `Time for a ${nMin} min rest.` :
    `Time for a ${nMin} min break.`;
  return { title: `${type} done`, text: `${text} Open the app to start it.` };
}

// Picks the verse for a block. With more than one verse for a type,
// the verses take turns, one per block.
export function verseFor(verses, type, index) {
  const list = verses[type] || [];
  if (!list.length) return null;
  return list[index % list.length];
}

// Checks state loaded from storage. Returns a safe state.
export function restoreState(saved) {
  const fresh = initialState();
  if (!saved || typeof saved !== "object") return fresh;
  const okSchedule =
    Array.isArray(saved.schedule) &&
    saved.schedule.every((b) => Array.isArray(b) && typeof b[0] === "string" && b[1] > 0);
  const statuses = ["idle", "running", "paused", "ended", "done", "empty"];
  if (!okSchedule || !statuses.includes(saved.status) || !Number.isInteger(saved.index)) {
    return { ...fresh, settings: { ...fresh.settings, ...(saved.settings || {}) } };
  }
  const state = { ...fresh, ...saved, settings: { ...fresh.settings, ...saved.settings } };
  if (state.schedule.length === 0) return { ...state, status: "empty", index: 0 };
  if (state.index >= state.schedule.length) return { ...state, status: "done", index: state.schedule.length };
  if (state.status === "running" && typeof state.endAt !== "number") return reset(state);
  return state;
}

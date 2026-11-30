import { test } from "node:test";
import assert from "node:assert/strict";
import * as L from "../logic.js";
import { VERSES } from "../verses.js";

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 0, 1, 15, 0, 0);

function plan(settings = {}) {
  const { state, errors } = L.generatePlan(L.initialState(), { ...L.DEFAULT_SETTINGS, ...settings });
  assert.deepEqual(errors, {});
  return state;
}

test("schedule: defaults for 2 hours", () => {
  assert.deepEqual(L.calculateSchedule(120), [
    ["Work", 25], ["Break", 5], ["Work", 25], ["Break", 5],
    ["Work", 25], ["Break", 5], ["Work", 25],
  ]);
});

test("schedule: Rest after every N work blocks", () => {
  assert.deepEqual(L.calculateSchedule(90, 25, 5, 30, 3), [
    ["Work", 25], ["Break", 5], ["Work", 25], ["Break", 5], ["Work", 25],
  ]);
  assert.deepEqual(L.calculateSchedule(120, 25, 5, 10, 2), [
    ["Work", 25], ["Break", 5], ["Work", 25], ["Rest", 10], ["Work", 25], ["Break", 5], ["Work", 25],
  ]);
});

test("schedule: too little time gives no blocks", () => {
  assert.deepEqual(L.calculateSchedule(20), []);
});

test("schedule: no hang or crash on zero values", () => {
  assert.deepEqual(L.calculateSchedule(60, 0), []);
  assert.deepEqual(L.calculateSchedule(60, 25, 5, 20, 0), []);
});

test("validate: bad inputs give messages", () => {
  const r = L.validateInputs({ hours: "abc", work: "0", shortBreak: "2.5", longBreak: "", interval: "-1" });
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.errors).sort(), ["hours", "interval", "longBreak", "shortBreak", "work"]);
  assert.match(r.errors.hours, /number/);
  assert.match(r.errors.shortBreak, /whole/);
});

test("validate: good inputs", () => {
  const r = L.validateInputs({ hours: " 1.5 ", work: "25", shortBreak: "5", longBreak: "30", interval: "3" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.values, { hours: 1.5, work: 25, shortBreak: 5, longBreak: 30, interval: 3 });
});

test("generatePlan: errors keep the old state", () => {
  const s = plan();
  const r = L.generatePlan(s, { ...L.DEFAULT_SETTINGS, work: "x" });
  assert.equal(r.state, s);
  assert.ok(r.errors.work);
});

test("generatePlan: hours to minutes uses int() like Python", () => {
  // 0.99 h = 59.4 min -> 59 min -> 2 blocks of 25 + one 5 break
  const s = plan({ hours: "0.99" });
  assert.deepEqual(s.schedule, [["Work", 25], ["Break", 5], ["Work", 25]]);
});

test("generatePlan: empty plan", () => {
  const s = plan({ hours: "0.2" });
  assert.equal(s.status, "empty");
  assert.equal(L.remainingSeconds(s, T0), 0);
});

test("start, run, pause, resume", () => {
  let s = plan();
  assert.equal(s.status, "idle");
  assert.equal(L.remainingSeconds(s, T0), 25 * 60);
  s = L.toggle(s, T0);
  assert.equal(s.status, "running");
  assert.equal(L.remainingSeconds(s, T0 + 10 * MIN), 15 * 60);
  s = L.toggle(s, T0 + 10 * MIN);
  assert.equal(s.status, "paused");
  // Time does not pass while paused.
  assert.equal(L.remainingSeconds(s, T0 + 60 * MIN), 15 * 60);
  s = L.toggle(s, T0 + 60 * MIN);
  assert.equal(L.remainingSeconds(s, T0 + 65 * MIN), 10 * 60);
});

test("remaining seconds round up", () => {
  const s = L.start(plan(), T0);
  assert.equal(L.remainingSeconds(s, T0 + 500), 25 * 60);
  assert.equal(L.remainingSeconds(s, T0 + 1000), 25 * 60 - 1);
});

test("tick ends a block when time is up, even after a long sleep", () => {
  let s = L.start(plan(), T0);
  assert.equal(L.tick(s, T0 + 24 * MIN).status, "running");
  s = L.tick(s, T0 + 3 * 60 * MIN);
  assert.equal(s.status, "ended");
  assert.equal(L.remainingSeconds(s, T0), 0);
  assert.equal(L.sessionProgress(s, T0), 100);
  // Start does nothing while the alarm waits for the user (as in pomo.py).
  assert.equal(L.start(s, T0).status, "ended");
});

test("reset restarts the current block", () => {
  let s = L.start(plan(), T0);
  s = L.next(s, T0 + MIN); // now on the Break, running
  s = L.reset(s);
  assert.equal(s.status, "idle");
  assert.equal(s.index, 1);
  assert.equal(L.remainingSeconds(s, T0), 5 * 60);
  // From "ended", reset also goes back to idle on the same block.
  s = L.tick(L.start(s, T0), T0 + 5 * MIN);
  assert.equal(s.status, "ended");
  s = L.reset(s);
  assert.equal(s.status, "idle");
  assert.equal(s.index, 1);
});

test("next starts the next block at once, then done", () => {
  let s = plan({ hours: "0.92" }); // 55 min: Work 25, Break 5, Work 25
  assert.equal(s.schedule.length, 3);
  s = L.next(s, T0);
  assert.equal(s.index, 1);
  assert.equal(s.status, "running");
  assert.equal(L.remainingSeconds(s, T0 + MIN), 4 * 60);
  s = L.next(L.next(s, T0), T0);
  assert.equal(s.status, "done");
  assert.equal(L.overallProgress(s, T0), 100);
  assert.equal(L.next(s, T0), s);
  // Reset from done restarts the plan.
  s = L.reset(s);
  assert.equal(s.index, 0);
  assert.equal(s.status, "idle");
});

test("progress values", () => {
  let s = L.start(plan({ hours: "0.92" }), T0); // total 55 min
  assert.equal(L.sessionProgress(s, T0), 0);
  assert.equal(L.overallProgress(s, T0), 0);
  assert.ok(Math.abs(L.sessionProgress(s, T0 + 5 * MIN) - 20) < 1e-9);
  s = L.next(s, T0);
  assert.ok(Math.abs(L.overallProgress(s, T0) - (25 / 55) * 100) < 1e-9);
});

test("expected end adds all later blocks", () => {
  const s = L.start(plan({ hours: "0.92" }), T0);
  assert.equal(L.expectedEnd(s, T0 + 5 * MIN).getTime(), T0 + 55 * MIN);
  // While paused, the end moves later, as in pomo.py.
  const p = L.pause(s, T0 + 5 * MIN);
  assert.equal(L.expectedEnd(p, T0 + 15 * MIN).getTime(), T0 + 65 * MIN);
});

test("formatTime and formatClock", () => {
  assert.equal(L.formatTime(0), "00:00");
  assert.equal(L.formatTime(125), "02:05");
  assert.equal(L.formatTime(120 * 60), "120:00");
  assert.equal(L.formatClock(new Date(2026, 0, 1, 15, 5)), "15:05");
  assert.equal(L.formatClock(new Date(2026, 0, 1, 0, 7)), "00:07");
  assert.equal(L.formatClock(new Date(2026, 0, 1, 12, 0)), "12:00");
  assert.equal(L.formatClock(new Date(2026, 0, 1, 23, 59)), "23:59");
});

test("verses: one per type now, and they take turns", () => {
  for (const type of ["Work", "Break", "Rest"]) {
    assert.ok(VERSES[type].length >= 1, type);
    assert.ok(VERSES[type][0].text && VERSES[type][0].ref);
  }
  const v = { Work: [{ ref: "a" }, { ref: "b" }] };
  assert.equal(L.verseFor(v, "Work", 0).ref, "a");
  assert.equal(L.verseFor(v, "Work", 3).ref, "b");
  assert.equal(L.verseFor(v, "Rest", 0), null);
});

test("restoreState: bad or old data gives a safe state", () => {
  assert.equal(L.restoreState(null).status, "empty");
  assert.equal(L.restoreState({ schedule: "x" }).status, "empty");
  const s = L.start(plan(), T0);
  const back = L.restoreState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back, s);
  const broken = { ...s, endAt: null };
  assert.equal(L.restoreState(broken).status, "idle");
  assert.equal(L.restoreState({ ...s, index: 99 }).status, "done");
});

const short = (plan) => plan.map(([t, m]) => t[0] + m).join(" ");

test("default presets are valid and give the expected plans", () => {
  const plan = (key) => L.generatePlan(L.initialState(), L.DEFAULT_PRESETS[key].settings).state.schedule;
  // Writing: 180 min, 25/5/20, rest after 3.
  assert.equal(short(plan("writing")), "W25 B5 W25 B5 W25 R20 W25 B5 W25 B5");
  // Coding: 180 min, 50/10/20, rest after 3. 50+10+50+10+50 = 170, then 10 min left < 20.
  assert.equal(short(plan("coding")), "W50 B10 W50 B10 W50");
});

test("presetSummary", () => {
  assert.equal(L.presetSummary(L.DEFAULT_PRESETS.writing.settings), "3 h · 25 / 5 / 20 · rest every 3");
});

test("restorePresets keeps good saved values and drops bad ones", () => {
  assert.deepEqual(L.restorePresets(null), L.DEFAULT_PRESETS);
  const saved = {
    writing: { label: "X", settings: { hours: "2", work: "30", shortBreak: "5", longBreak: "15", interval: "4" } },
    coding: { settings: { hours: "2", work: "0", shortBreak: "5", longBreak: "15", interval: "4" } },
  };
  const r = L.restorePresets(saved);
  assert.equal(r.writing.label, "Writing");
  assert.equal(r.writing.settings.work, "30");
  assert.deepEqual(r.coding, L.DEFAULT_PRESETS.coding);
  assert.deepEqual(L.restorePresets({ writing: "junk" }).writing, L.DEFAULT_PRESETS.writing);
});

test("pushMessage text for each block end", () => {
  const plan = L.generatePlan(L.initialState(), L.DEFAULT_PRESETS.writing.settings).state;
  // W25 B5 W25 B5 W25 R20 W25 B5 W25 B5
  assert.deepEqual(L.pushMessage(plan), { title: "Work done", text: "Time for a 5 min break. Open the app to start it." });
  assert.equal(L.pushMessage({ ...plan, index: 1 }).text, "Time to work for 25 min. Open the app to start it.");
  assert.equal(L.pushMessage({ ...plan, index: 4 }).text, "Time for a 20 min rest. Open the app to start it.");
  assert.equal(L.pushMessage({ ...plan, index: 5 }).title, "Rest done");
  assert.deepEqual(L.pushMessage({ ...plan, index: 9 }), { title: "All sessions done", text: "Break done. Your plan is complete." });
  assert.equal(L.pushMessage(L.initialState()), null);
});

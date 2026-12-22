// interval.test.js — The user-chosen delay between an answer and the next question.
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers');

const { store, scheduler, notes } = setup({ useEnvInterval: false });
scheduler.init({ notify: (n) => notes.push(n), onChange: () => {} });
const MIN = 60 * 1000;

test('default is 1 hour', () => {
  assert.strictEqual(store.get().settings.intervalMinutes, 60);
  assert.strictEqual(scheduler.intervalMs(), 60 * MIN);
  assert.strictEqual(store.publicState().intervalMinutes, 60);
});

test('rejects values outside 5 min – 24 h', () => {
  for (const bad of [0, 4, 24 * 60 + 1, 'abc', NaN, -30]) {
    assert.throws(() => scheduler.setIntervalMinutes(bad), /between 5 minutes and 24 hours/);
  }
  assert.strictEqual(store.get().settings.intervalMinutes, 60);
});

test('answer schedules the next question using the chosen delay', async () => {
  store.setApiKey('gsk_x');
  scheduler.setIntervalMinutes(90); // 1 h 30
  await scheduler.startTopic('anything');
  const id = store.get().pendingQuestionId;
  const before = Date.now();
  const res = scheduler.answer(id, 0);
  assert.ok(res.nextDueAt >= before + 90 * MIN && res.nextDueAt <= Date.now() + 90 * MIN);
});

test('changing the delay moves the already-scheduled question (counted from the last answer)', () => {
  const due = store.get().nextDueAt; // last answer + 90 min
  scheduler.setIntervalMinutes(30);
  assert.strictEqual(store.get().nextDueAt, due - 60 * MIN);
  scheduler.setIntervalMinutes(120);
  assert.strictEqual(store.get().nextDueAt, due + 30 * MIN);
});

test('a shorter delay that has already passed makes the question due now', async () => {
  store.update((s) => (s.nextDueAt = Date.now() + 50 * MIN)); // answered 70 min ago with a 2 h delay
  const sent = notes.length;
  scheduler.setIntervalMinutes(15);
  assert.ok(store.get().nextDueAt <= Date.now());
  await scheduler.tick();
  assert.strictEqual(notes.length, sent + 1);
});

test('reminders for an unanswered question follow the chosen delay', async () => {
  scheduler.setIntervalMinutes(45);
  const sent = notes.length;
  store.update((s) => (s.lastNotifiedAt = Date.now() - 44 * MIN));
  await scheduler.tick();
  assert.strictEqual(notes.length, sent, 'no reminder before 45 min');
  store.update((s) => (s.lastNotifiedAt = Date.now() - 46 * MIN));
  await scheduler.tick();
  assert.strictEqual(notes.length, sent + 1);
  assert.match(notes.at(-1).title, /Still waiting/);
});

test('a corrupt saved value falls back to 1 hour', () => {
  store.update((s) => (s.settings.intervalMinutes = 'oops'));
  assert.strictEqual(scheduler.intervalMs(), 60 * MIN);
});

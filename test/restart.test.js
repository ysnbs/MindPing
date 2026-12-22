// restart.test.js — What store.load() does with a state file left by a previous run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { setup } = require('./helpers');

const { tmp, store, scheduler, notes } = setup();
const FILE = path.join(tmp, 'mindping-state.json');
const write = (obj) => fs.writeFileSync(FILE, typeof obj === 'string' ? obj : JSON.stringify(obj));
const q = (i, answered = false) => ({ id: `1-${i}`, question: `q${i}?`, options: ['a', 'b', 'c', 'd'], answerIndex: 0, answered });

test('restart while planning, no questions yet → idle, half-planned topic dropped', () => {
  write({ status: 'planning', topic: { title: 'T', questionCount: 10, subtopics: ['a'], startedAt: 1 }, questions: [] });
  const s = store.load();
  assert.strictEqual(s.status, 'idle');
  assert.strictEqual(s.topic, null);
  assert.strictEqual(store.publicState().progress.total, 0);
});

test('restart while planning with questions already saved → running', () => {
  write({ status: 'planning', topic: { title: 'T', questionCount: 10, subtopics: ['a'], startedAt: 1 }, questions: [q(0)] });
  assert.strictEqual(store.load().status, 'running');
});

test('restart while planning without a topic → idle', () => {
  write({ status: 'planning', topic: null, questions: [] });
  assert.strictEqual(store.load().status, 'idle');
});

test('corrupt or empty state file → defaults, settings merged', () => {
  write('{not json');
  assert.strictEqual(store.load().status, 'idle');
  write('null');
  assert.strictEqual(store.load().settings.model, 'llama-3.3-70b-versatile');
  write({ settings: { model: 'custom' } });
  const s = store.load();
  assert.strictEqual(s.settings.model, 'custom');
  assert.strictEqual(s.settings.apiKeyEnc, null);
  assert.deepStrictEqual(s.history, []);
});

test('restart with an unanswered question pending for over an interval → one reminder', async () => {
  write({
    status: 'running',
    topic: { title: 'T', questionCount: 2, subtopics: ['a'], startedAt: 1 },
    questions: [q(0, true), q(1)],
    pendingQuestionId: '1-1',
    lastNotifiedAt: Date.now() - 2 * 60000,
    settings: { apiKeyEnc: Buffer.from('enc:k').toString('base64') },
  });
  store.load();
  scheduler.init({ notify: (n) => notes.push(n), onChange: () => {} });
  await scheduler.tick();
  await scheduler.tick();
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].title, /Still waiting/);
  assert.strictEqual(notes[0].questionId, '1-1');
});

test('the api key survives a restart', () => {
  store.setApiKey('gsk_keep');
  store.load();
  assert.strictEqual(store.getApiKey(), 'gsk_keep');
});

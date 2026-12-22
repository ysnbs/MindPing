// engine.test.js — Tests the learning engine without Electron or network.
// Run: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const os = require('os');
const fs = require('fs');
const path = require('path');

// --- Fake "electron" module (only what store.js needs) ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindping-test-'));
const fakeElectron = {
  app: { getPath: () => tmp },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + s),
    decryptString: (b) => b.toString().replace(/^enc:/, ''),
  },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return fakeElectron;
  return origLoad.call(this, req, ...rest);
};

// --- Fake Groq API ---
let calls = [];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  calls.push(body);
  const sys = body.messages[0].content;
  let content;
  if (sys.includes('curriculum designer')) {
    content = JSON.stringify({ title: 'Photosynthesis', breadth: 'narrow', questionCount: 99, subtopics: ['Light reactions', 'Calvin cycle'] });
  } else {
    const n = calls.length;
    const questions = Array.from({ length: 10 }, (_, i) => ({
      question: `Q${n}-${i}?`,
      options: ['a', 'b', 'c', 'd'],
      answerIndex: i % 4,
      explanation: 'because',
      subtopic: 'Light reactions',
    }));
    questions.push({ question: 'bad', options: ['x', 'y'], answerIndex: 0 }); // invalid: dropped
    content = JSON.stringify({ questions });
  }
  return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
};

process.env.LEARN_INTERVAL_MS = '60000';
const store = require('../src/store');
const scheduler = require('../src/scheduler');

const notes = [];
scheduler.init({ notify: (n) => notes.push(n), onChange: () => {} });

test('api key is stored encrypted and never exposed', () => {
  store.setApiKey('gsk_secret');
  assert.strictEqual(store.getApiKey(), 'gsk_secret');
  const raw = fs.readFileSync(path.join(tmp, 'mindping-state.json'), 'utf8');
  assert.ok(!raw.includes('gsk_secret'));
  assert.ok(!JSON.stringify(store.publicState()).includes('gsk_secret'));
});

test('start topic: clamps count by breadth, buffers questions, sends first notification', async () => {
  await scheduler.startTopic('photosynthesis');
  const s = store.get();
  assert.strictEqual(s.topic.breadth, 'narrow');
  assert.strictEqual(s.topic.questionCount, 15); // 99 clamped to narrow max
  assert.strictEqual(s.questions.length, 10); // invalid item dropped
  assert.strictEqual(s.status, 'running');
  assert.ok(s.pendingQuestionId);
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].title, /Question 1\/15/);
});

test('answer: grades, then next question is 1 interval after the answer', async () => {
  const id = store.get().pendingQuestionId;
  const before = Date.now();
  const res = scheduler.answer(id, 0);
  assert.strictEqual(res.correct, true);
  assert.ok(res.nextDueAt >= before + 60000);
  await scheduler.tick();
  assert.strictEqual(notes.length, 1, 'no notification before the interval');
  store.update((s) => (s.nextDueAt = Date.now() - 1));
  await scheduler.tick();
  assert.strictEqual(notes.length, 2);
});

test('getQuestion hides the answer until answered', () => {
  const q = scheduler.getQuestion();
  assert.strictEqual(q.answerIndex, undefined);
});

test('pause stops notifications, resume schedules soon', async () => {
  scheduler.pause();
  store.update((s) => {
    s.nextDueAt = 0;
    s.lastNotifiedAt = 0;
  });
  await scheduler.tick();
  assert.strictEqual(notes.length, 2);
  scheduler.resume();
  assert.strictEqual(store.get().status, 'running');
  assert.strictEqual(store.get().pendingQuestionId, null);
  assert.ok(store.get().nextDueAt > Date.now());
});

test('answering every question completes the topic', async () => {
  for (let i = 0; i < 40 && store.get().status === 'running'; i++) {
    store.update((s) => (s.nextDueAt = 0));
    await scheduler.tick();
    const id = store.get().pendingQuestionId;
    if (id) scheduler.answer(id, 1);
  }
  const s = store.get();
  assert.strictEqual(s.status, 'done');
  assert.strictEqual(s.questions.filter((q) => q.answered).length, 15);
  assert.match(notes.at(-1).title, /Topic complete/);
});

test('change topic archives the old one', async () => {
  await scheduler.startTopic('Roman history');
  const s = store.get();
  assert.strictEqual(s.history[0].title, 'Photosynthesis');
  assert.strictEqual(s.history[0].total, 15);
  assert.strictEqual(s.progress, undefined);
  assert.strictEqual(store.publicState().progress.answered, 0);
});

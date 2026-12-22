// edge.test.js — State edge cases of the scheduler: pause, stale questions, more questions,
// stop/change topic while a Groq batch is still in flight, concurrent ticks.
const test = require('node:test');
const assert = require('node:assert');
const { setup, deferred } = require('./helpers');

const { api, store, scheduler, notes } = setup();
scheduler.init({ notify: (n) => notes.push(n), onChange: () => {} });
store.setApiKey('gsk_test');

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const unanswered = () => store.get().questions.filter((q) => !q.answered);
const answerAllBut = (keep) => {
  for (const q of unanswered().slice(0, Math.max(0, unanswered().length - keep))) scheduler.answer(q.id, 0);
};

test('answering while paused: no notification, stays paused, resume reschedules', async () => {
  await scheduler.startTopic('pause topic');
  const id = store.get().pendingQuestionId;
  scheduler.pause();
  const before = notes.length;
  const res = scheduler.answer(id, 1);
  assert.strictEqual(typeof res.correct, 'boolean');
  assert.strictEqual(store.get().status, 'paused');
  assert.strictEqual(store.get().pendingQuestionId, null);
  store.update((s) => (s.nextDueAt = 0));
  await scheduler.tick();
  assert.strictEqual(notes.length, before, 'paused: tick sends nothing');
  scheduler.resume();
  assert.strictEqual(store.get().status, 'running');
  assert.ok(store.get().nextDueAt > Date.now());
});

test('answering the last question while paused completes the topic', async () => {
  scheduler.pause();
  for (const q of unanswered()) scheduler.answer(q.id, 0);
  assert.strictEqual(store.get().status, 'done');
  assert.match(notes.at(-1).title, /Topic complete/);
});

test('invalid answer index is rejected', () => {
  const q = store.get().questions[0];
  assert.throws(() => scheduler.answer(q.id, 9), /Invalid answer/);
  assert.throws(() => scheduler.answer(q.id, '1'), /Invalid answer/);
});

test('moreQuestions after done: adds 10, generates them and sends the next one', async () => {
  const before = notes.length;
  const total = store.get().topic.questionCount;
  scheduler.moreQuestions();
  assert.strictEqual(store.get().status, 'running');
  assert.strictEqual(store.get().topic.questionCount, total + 10);
  await flush(10);
  assert.strictEqual(store.get().questions.length, total + 10);
  assert.ok(store.get().pendingQuestionId);
  assert.strictEqual(notes.length, before + 1);
  assert.match(notes.at(-1).title, new RegExp(`Question ${total + 1}/${total + 10}`));
});

test('moreQuestions while paused keeps it paused', async () => {
  scheduler.pause();
  scheduler.moreQuestions();
  await flush(10);
  assert.strictEqual(store.get().status, 'paused');
  scheduler.resume();
});

test('stale question from an old topic: answer throws, getQuestion falls back to the current one', async () => {
  const staleId = store.get().pendingQuestionId;
  await scheduler.startTopic('new topic');
  assert.throws(() => scheduler.answer(staleId, 0), /Question not found/);
  const q = scheduler.getQuestion(staleId);
  assert.strictEqual(q.id, store.get().pendingQuestionId);
  assert.notStrictEqual(q.id, staleId);
});

test('startTopic while already planning is refused', async () => {
  const gate = deferred();
  api.handler = async (kind) => (kind === 'plan' ? (await gate.promise, null) : null);
  const p1 = scheduler.startTopic('slow plan');
  await flush();
  assert.strictEqual(store.get().status, 'planning');
  await assert.rejects(scheduler.startTopic('second'), /already being prepared/);
  gate.resolve();
  api.handler = null;
  await p1;
  assert.strictEqual(store.get().status, 'running');
});

test('stopTopic while a batch is in flight: the late batch is dropped, no error shown', async () => {
  api.handler = (kind) => (kind === 'plan' ? api.reply.content(api.okPlan({ breadth: 'medium', questionCount: 20 })) : null);
  await scheduler.startTopic('medium topic');
  api.handler = null;
  assert.strictEqual(store.get().questions.length, 10);

  const gate = deferred();
  api.handler = async (kind) => {
    if (kind === 'batch') await gate.promise;
    return null;
  };
  answerAllBut(2); // buffer low: a batch request starts and hangs
  await flush();
  scheduler.stopTopic();
  gate.resolve();
  await flush(10);
  api.handler = null;
  const s = store.get();
  assert.strictEqual(s.status, 'idle');
  assert.strictEqual(s.topic, null);
  assert.strictEqual(s.questions.length, 0);
  assert.strictEqual(s.lastError, null);
});

test('change topic while the old batch is in flight: new topic still gets its own questions', async () => {
  api.handler = (kind) => (kind === 'plan' ? api.reply.content(api.okPlan({ breadth: 'medium', questionCount: 20 })) : null);
  await scheduler.startTopic('old topic');
  const gate = deferred();
  api.handler = async (kind, body, def) => {
    if (kind === 'plan') return api.reply.content(api.okPlan({ title: 'Fresh', breadth: 'narrow' }));
    if (body.messages[1].content.startsWith('Topic: Topic')) await gate.promise; // old topic's batch hangs
    return def(kind);
  };
  answerAllBut(2);
  await flush();
  const p = scheduler.startTopic('fresh topic');
  await flush();
  gate.resolve();
  await p; // used to fail with "No questions were generated." (it awaited the old topic's batch)
  api.handler = null;
  const s = store.get();
  assert.strictEqual(s.topic.title, 'Fresh');
  assert.strictEqual(s.status, 'running');
  assert.strictEqual(s.questions.length, 10);
  assert.ok(s.questions.every((q) => q.id.startsWith(String(s.topic.startedAt))));
});

test('pause during a tick that waits for Groq: no notification is sent', async () => {
  api.handler = (kind) => (kind === 'plan' ? api.reply.content(api.okPlan({ breadth: 'medium', questionCount: 20 })) : null);
  await scheduler.startTopic('tick race');
  for (const q of unanswered()) scheduler.answer(q.id, 0); // nothing left to send
  await flush(10);
  // Remove whatever the background refill produced so the next tick must wait on the network.
  store.update((s) => {
    s.questions = s.questions.filter((q) => q.answered);
    s.pendingQuestionId = null;
    s.nextDueAt = 0;
  });
  const gate = deferred();
  api.handler = async (kind) => {
    if (kind === 'batch') await gate.promise;
    return null;
  };
  const before = notes.length;
  const t = scheduler.tick();
  await flush();
  scheduler.pause();
  gate.resolve();
  await t;
  api.handler = null;
  assert.strictEqual(notes.length, before);
  assert.strictEqual(store.get().pendingQuestionId, null);
  scheduler.resume();
});

test('two concurrent ticks waiting on the same batch send only one notification', async () => {
  store.update((s) => {
    s.questions = s.questions.filter((q) => q.answered);
    s.pendingQuestionId = null;
    s.nextDueAt = 0;
  });
  const gate = deferred();
  api.handler = async (kind) => {
    if (kind === 'batch') await gate.promise;
    return null;
  };
  const before = notes.length;
  const t1 = scheduler.tick();
  const t2 = scheduler.tick();
  await flush();
  gate.resolve();
  await Promise.all([t1, t2]);
  api.handler = null;
  assert.strictEqual(notes.length, before + 1);
});

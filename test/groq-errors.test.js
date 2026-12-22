// groq-errors.test.js — Groq failure paths (401, 429, bad JSON, empty batch) and recovery on the next tick.
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers');

const { api, store, scheduler, groq, notes, httpError } = setup();
scheduler.init({ notify: (n) => notes.push(n), onChange: () => {} });

const creds = { apiKey: 'k', model: 'm' };
const topic = { title: 'T', questionCount: 20, subtopics: ['a'] };

test('chat errors: 401 message, 429 with non-JSON body, bad JSON, JSON null', async () => {
  api.handler = () => httpError(401, { error: { message: 'Invalid API Key' } });
  await assert.rejects(groq.planTopic({ ...creds, topic: 'x' }), /Groq: Invalid API Key/);

  api.handler = () => ({ ok: false, status: 429, json: async () => { throw new SyntaxError('html'); } });
  await assert.rejects(groq.generateBatch({ ...creds, topic, existing: [] }), /Groq: HTTP 429/);

  api.handler = () => api.reply.raw('not json at all');
  await assert.rejects(groq.planTopic({ ...creds, topic: 'x' }), /valid JSON/);

  api.handler = () => api.reply.raw('null'); // used to crash with "Cannot read properties of null"
  await assert.rejects(groq.planTopic({ ...creds, topic: 'x' }), /valid JSON/);

  api.handler = () => ({ ok: true, status: 200, json: async () => ({}) }); // no choices at all
  await assert.rejects(groq.generateBatch({ ...creds, topic, existing: [] }), /valid JSON/);
  api.handler = null;
});

test('planTopic sanitises a sloppy plan', async () => {
  api.handler = () => api.reply.content({ title: '  ', breadth: 'huge', questionCount: 'lots', subtopics: [1, '', 'ok'] });
  const plan = await groq.planTopic({ ...creds, topic: 'raw topic' });
  api.handler = null;
  assert.deepStrictEqual(plan, { title: 'raw topic', breadth: 'medium', questionCount: 20, subtopics: ['ok'] });
});

test('generateBatch drops invalid questions (dup options, bad index, wrong option count)', async () => {
  api.handler = () =>
    api.reply.content({
      questions: [
        { question: 'ok?', options: ['a', 'b', 'c', 'd'], answerIndex: 2 },
        { question: 'dup?', options: ['a', 'A ', 'c', 'd'], answerIndex: 0 },
        { question: 'idx?', options: ['a', 'b', 'c', 'd'], answerIndex: 4 },
        { question: 'str?', options: ['a', 'b', 'c', 'd'], answerIndex: '1' },
        { question: '3?', options: ['a', 'b', 'c'], answerIndex: 0 },
        null,
      ],
    });
  const list = await groq.generateBatch({ ...creds, topic, existing: [] });
  api.handler = null;
  assert.deepStrictEqual(list.map((q) => q.question), ['ok?']);
});

test('startTopic without a key fails fast without calling Groq', async () => {
  const n = api.calls.length;
  await assert.rejects(scheduler.startTopic('x'), /API key/);
  assert.strictEqual(api.calls.length, n);
});

test('startTopic: 401 on plan → idle with the error, nothing half-created', async () => {
  store.setApiKey('gsk_bad');
  api.handler = () => httpError(401, { error: { message: 'Invalid API Key' } });
  await assert.rejects(scheduler.startTopic('x'), /Invalid API Key/);
  const s = store.get();
  assert.strictEqual(s.status, 'idle');
  assert.strictEqual(s.topic, null);
  assert.match(s.lastError, /Invalid API Key/);
});

test('startTopic: empty batch → fails with a clear message', async () => {
  api.handler = (kind) => (kind === 'batch' ? api.reply.content({ questions: [] }) : null);
  await assert.rejects(scheduler.startTopic('x'), /No questions were generated/);
  assert.strictEqual(store.get().status, 'idle');
  api.handler = null;
});

test('a failed topic switch keeps the current topic and its progress', async () => {
  api.handler = (kind) => (kind === 'plan' ? api.reply.content(api.okPlan({ breadth: 'medium', questionCount: 20 })) : null);
  await scheduler.startTopic('first');
  api.handler = null;
  const id = store.get().pendingQuestionId;
  scheduler.answer(id, 0);
  const before = structuredClone(store.get());

  api.handler = () => httpError(429, { error: { message: 'Rate limit reached' } });
  await assert.rejects(scheduler.startTopic('second'), /Rate limit/);
  api.handler = null;
  const s = store.get();
  assert.strictEqual(s.status, 'running');
  assert.strictEqual(s.topic.startedAt, before.topic.startedAt);
  assert.strictEqual(s.questions.filter((q) => q.answered).length, 1);
  assert.strictEqual(s.history.length, before.history.length, 'not archived twice');
  assert.match(s.lastError, /Rate limit/);
});

test('429 while running: error recorded, next tick retries and clears it', async () => {
  // Leave the buffer empty so the next tick has to fetch.
  store.update((s) => {
    s.questions = s.questions.filter((q) => q.answered);
    s.pendingQuestionId = null;
    s.nextDueAt = 0;
    s.lastError = null;
  });
  const before = notes.length;
  api.handler = (kind) => (kind === 'batch' ? httpError(429, { error: { message: 'Rate limit reached' } }) : null);
  await scheduler.tick();
  assert.strictEqual(notes.length, before, 'nothing to send yet');
  assert.match(store.get().lastError, /Rate limit/);
  assert.strictEqual(store.get().status, 'running');

  api.handler = (kind) => (kind === 'batch' ? api.reply.raw('{oops') : null);
  await scheduler.tick();
  assert.match(store.get().lastError, /valid JSON/);

  api.handler = null;
  await scheduler.tick();
  assert.strictEqual(store.get().lastError, null);
  assert.strictEqual(notes.length, before + 1);
  assert.ok(store.get().pendingQuestionId);
});

test('empty batch while running: retries on a later tick without sending anything', async () => {
  scheduler.answer(store.get().pendingQuestionId, 0);
  store.update((s) => {
    s.questions = s.questions.filter((q) => q.answered);
    s.nextDueAt = 0;
  });
  const before = notes.length;
  api.handler = (kind) => (kind === 'batch' ? api.reply.content({ questions: [] }) : null);
  await scheduler.tick();
  assert.strictEqual(notes.length, before);
  api.handler = null;
  await scheduler.tick();
  assert.strictEqual(notes.length, before + 1);
});

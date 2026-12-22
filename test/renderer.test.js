// renderer.test.js — Runs renderer/quiz.js and renderer/settings.js against a tiny fake DOM
// to check keyboard handling, double answers, error recovery and buttons re-enabling.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeDom() {
  const byId = new Map();
  const docListeners = {};
  const document = {
    activeElement: null,
    getElementById: (id) => byId.get(id) || byId.set(id, el('div', id)).get(id),
    createElement: (tag) => el(tag),
    addEventListener: (t, fn) => (docListeners[t] ||= []).push(fn),
  };
  function el(tag, id) {
    const classes = new Set();
    const listeners = {};
    const e = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '', placeholder: '', checked: false, children: [], attrs: {},
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      classList: {
        add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
        toggle: (c, on) => ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      },
      addEventListener: (t, fn) => (listeners[t] ||= []).push(fn),
      fire: (t, ev = {}) => Promise.all((listeners[t] || []).map((fn) => fn({ target: e, ...ev }))),
      replaceChildren: (...c) => (e.children = c),
      append: (...c) => e.children.push(...c),
      appendChild: (c) => e.children.push(c),
      setAttribute: (k, v) => (e.attrs[k] = v),
      focus: () => (document.activeElement = e),
      get firstChild() { return e.children[0] || null; },
      get text() { return e.textContent || e.children.map((c) => c.text).join(''); },
    };
    return e;
  }
  const key = (k, mods = {}) => Promise.all((docListeners.keydown || []).map((fn) => fn({ key: k, ...mods })));
  return { document, key };
}

function run(file, api, search = '') {
  const dom = makeDom();
  const ctx = { window: { mindping: api }, document: dom.document, location: { search }, URLSearchParams, console, Promise, setTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', file), 'utf8'), ctx);
  return { ...dom, $: dom.document.getElementById };
}

const tick = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

const XSS = '<img src=x onerror=alert(1)>';
const question = (id = 'q1') => ({ id, question: XSS, options: [XSS, 'b', 'c', 'd'], index: 1, total: 10, topic: 'T' });

test('quiz: data is rendered as text, keys A-D/1-4 answer once, modifiers are ignored', async () => {
  const answers = [];
  let release;
  const api = {
    getQuestion: async () => question(),
    answer: (id, i) => {
      answers.push([id, i]);
      return new Promise((r) => (release = () => r({ correct: i === 0, answerIndex: 0, explanation: XSS, nextDueAt: Date.now(), done: false })));
    },
    getState: async () => ({}), closeQuiz: async () => {}, openSettings: async () => {}, onShowQuestion: () => {},
  };
  const { $, key } = run('quiz.js', api, '?id=q1');
  await tick();
  assert.strictEqual($('q-text').textContent, XSS); // shown literally, never parsed as HTML
  assert.strictEqual($('options').children.length, 4);
  assert.strictEqual($('options').children[0].children[1].textContent, XSS);

  await key('c', { ctrlKey: true }); // Ctrl+C (copy) must not answer C
  await key('a', { ctrlKey: true });
  assert.strictEqual(answers.length, 0);

  key('2'); // answer B…
  key('b'); // …and a fast second press while the first is still saving
  await tick();
  assert.deepStrictEqual(answers, [['q1', 1]]);
  release();
  await tick();
  assert.strictEqual($('feedback').hidden, false);
  assert.match($('verdict').textContent, /The answer is A/);
  assert.strictEqual($('explanation').textContent, XSS);
  assert.ok($('options').children.every((b) => b.disabled));
  await key('d');
  assert.strictEqual(answers.length, 1, 'no answer after the result is shown');
});

test('quiz: answering a stale question reloads the current one instead of failing silently', async () => {
  const asked = [];
  const api = {
    getQuestion: async (id) => (asked.push(id), id === 'old' ? question('old') : question('cur')),
    answer: async (id) => {
      if (id === 'old') throw new Error('Question not found.');
      return { correct: true, answerIndex: 0, explanation: '', nextDueAt: null, done: false };
    },
    getState: async () => ({}), closeQuiz: async () => {}, openSettings: async () => {}, onShowQuestion: () => {},
  };
  const { $, key } = run('quiz.js', api, '?id=old');
  await tick();
  await key('a');
  await tick();
  assert.deepStrictEqual(asked, ['old', null]);
  assert.strictEqual($('feedback').hidden, true, 'the current question is shown, unanswered');
  await key('a');
  await tick();
  assert.strictEqual($('feedback').hidden, false);
});

test('quiz: Escape closes', async () => {
  let closed = 0;
  const api = { getQuestion: async () => null, closeQuiz: async () => closed++, openSettings: async () => {}, onShowQuestion: () => {} };
  const { $, key } = run('quiz.js', api);
  await tick();
  assert.strictEqual($('empty').hidden, false);
  await key('Escape');
  assert.strictEqual(closed, 1);
});

const baseState = { hasApiKey: true, model: 'm', status: 'idle', topic: null, progress: { answered: 0, correct: 0, total: 0 }, answers: [], history: [] };

test('settings: a failed start shows the error and re-enables the button; Enter twice starts once', async () => {
  let starts = 0;
  let fail;
  const api = {
    getState: async () => baseState,
    startTopic: () => (starts++, new Promise((_, rej) => (fail = () => rej(new Error('Groq: Invalid API Key'))))),
    onState: () => {}, openExternal: async () => {}, setOpenAtLogin: async () => {},
  };
  const { $ } = run('settings.js', api);
  await tick();
  $('topic-input').value = 'Roman history';
  $('topic-input').fire('keydown', { key: 'Enter' });
  $('topic-input').fire('keydown', { key: 'Enter' });
  await tick();
  assert.strictEqual(starts, 1);
  assert.strictEqual($('start-btn').disabled, true);
  fail();
  await tick();
  assert.strictEqual($('start-btn').disabled, false);
  assert.strictEqual($('topic-msg').textContent, 'Groq: Invalid API Key');
  assert.match($('topic-msg').className, /err/);
});

test('settings: IME composition Enter does not start a topic', async () => {
  let starts = 0;
  const api = { getState: async () => baseState, startTopic: async () => starts++, onState: () => {} };
  const { $ } = run('settings.js', api);
  await tick();
  $('topic-input').value = 'x';
  await $('topic-input').fire('keydown', { key: 'Enter', isComposing: true });
  assert.strictEqual(starts, 0);
});

test('settings: pause/resume/more errors are shown and buttons re-enabled; history is text only', async () => {
  const running = {
    ...baseState,
    status: 'running',
    topic: { title: XSS, breadth: 'narrow', questionCount: 10 },
    progress: { answered: 1, correct: 1, total: 10 },
    answers: [true],
    history: [{ title: XSS, correct: 1, total: 2 }],
  };
  const api = { getState: async () => running, pause: async () => { throw new Error('boom'); }, onState: () => {} };
  const { $ } = run('settings.js', api);
  await tick();
  assert.strictEqual($('topic-title').textContent, XSS);
  assert.strictEqual($('history').children[0].children[0].textContent, XSS);
  assert.strictEqual($('ticks').children.length, 10);
  await $('pause-btn').fire('click');
  await tick();
  assert.strictEqual($('pause-btn').disabled, false);
  assert.strictEqual($('run-msg').textContent, 'boom');
});

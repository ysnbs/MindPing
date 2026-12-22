// helpers.js — Shared fakes for the test files: a fake "electron" module and a scriptable Groq API.
// Each *.test.js runs in its own process, so every file gets a fresh temp folder and fresh state.
const Module = require('module');
const os = require('os');
const fs = require('fs');
const path = require('path');

function setup({ preState, useEnvInterval = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindping-test-'));
  if (preState) fs.writeFileSync(path.join(tmp, 'mindping-state.json'), JSON.stringify(preState));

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

  const api = { calls: [], seq: 0, handler: null };

  // Default replies: a valid plan, and batches of unique valid questions.
  api.okPlan = (extra = {}) => ({ title: 'Topic', breadth: 'narrow', questionCount: 10, subtopics: ['A', 'B'], ...extra });
  api.okBatch = (n = 10) =>
    Array.from({ length: n }, (_, i) => ({
      question: `Q${++api.seq}-${i}?`,
      options: ['a', 'b', 'c', 'd'],
      answerIndex: i % 4,
      explanation: 'because',
      subtopic: 'A',
    }));
  const content = (obj) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(obj) } }] }) });
  api.reply = { content, raw: (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }] }) }) };

  const defaultHandler = (kind) => (kind === 'plan' ? content(api.okPlan()) : content({ questions: api.okBatch() }));

  global.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const kind = body.messages[0].content.includes('curriculum designer') ? 'plan' : 'batch';
    api.calls.push({ kind, body });
    const h = api.handler || defaultHandler;
    const res = await h(kind, body, defaultHandler);
    return res || defaultHandler(kind);
  };

  if (useEnvInterval) process.env.LEARN_INTERVAL_MS = '60000';
  else delete process.env.LEARN_INTERVAL_MS; // use the user's "New question every" setting
  const store = require('../src/store');
  const scheduler = require('../src/scheduler');
  const groq = require('../src/groq');
  const notes = [];
  return { tmp, api, store, scheduler, groq, notes, httpError: (status, body) => ({ ok: false, status, json: async () => body }) };
}

// A promise you can resolve from outside: used to keep a Groq request "in flight".
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

module.exports = { setup, deferred };

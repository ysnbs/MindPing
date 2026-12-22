// store.js — Persists all app state in a JSON file inside the user's data folder.
// The Groq API key is encrypted with the OS keychain (Electron safeStorage).
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const FILE = () => path.join(app.getPath('userData'), 'mindping-state.json');

const DEFAULT_STATE = {
  settings: {
    apiKeyEnc: null, // base64 of the encrypted key (or plain text if encryption is unavailable)
    apiKeyPlain: false,
    model: 'llama-3.3-70b-versatile',
    openAtLogin: false,
    intervalMinutes: 60, // delay between an answer and the next question (user setting)
  },
  topic: null, // { title, breadth, questionCount, subtopics, startedAt }
  questions: [], // [{ id, question, options[4], answerIndex, explanation, subtopic, answered, chosen, correct }]
  status: 'idle', // idle | planning | running | paused | done
  nextDueAt: null, // timestamp (ms) for the next notification
  pendingQuestionId: null, // question currently shown/awaiting an answer
  lastNotifiedAt: null,
  lastError: null,
  history: [], // archived topics: [{ title, total, correct, finishedAt }]
};

let state = null;

function load() {
  try {
    const raw = fs.readFileSync(FILE(), 'utf8');
    const parsed = JSON.parse(raw);
    state = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
    };
  } catch {
    state = structuredClone(DEFAULT_STATE);
  }
  // "planning" can't survive a restart: fall back to idle so the user can retry.
  if (state.status === 'planning') {
    if (state.topic && state.questions.length) state.status = 'running';
    else {
      state.status = 'idle';
      state.topic = null; // a half-planned topic without questions can't be resumed
      state.questions = [];
      state.pendingQuestionId = null;
      state.nextDueAt = null;
    }
  }
  return state;
}

function get() {
  return state || load();
}

function save() {
  const tmp = FILE() + '.tmp';
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE()); // atomic replace: never leaves a half-written file
}

function update(mutator) {
  mutator(get());
  save();
  return state;
}

function setApiKey(key) {
  update((s) => {
    if (!key) {
      s.settings.apiKeyEnc = null;
      return;
    }
    if (safeStorage.isEncryptionAvailable()) {
      s.settings.apiKeyEnc = safeStorage.encryptString(key).toString('base64');
      s.settings.apiKeyPlain = false;
    } else {
      s.settings.apiKeyEnc = Buffer.from(key, 'utf8').toString('base64');
      s.settings.apiKeyPlain = true;
    }
  });
}

function getApiKey() {
  const { apiKeyEnc, apiKeyPlain } = get().settings;
  if (!apiKeyEnc) return null;
  const buf = Buffer.from(apiKeyEnc, 'base64');
  try {
    return apiKeyPlain ? buf.toString('utf8') : safeStorage.decryptString(buf);
  } catch {
    return null;
  }
}

// State sent to the windows: never includes the key itself.
function publicState() {
  const s = get();
  const answered = s.questions.filter((q) => q.answered);
  return {
    hasApiKey: !!s.settings.apiKeyEnc,
    model: s.settings.model,
    openAtLogin: s.settings.openAtLogin,
    intervalMinutes: s.settings.intervalMinutes,
    topic: s.topic,
    status: s.status,
    nextDueAt: s.nextDueAt,
    pendingQuestionId: s.pendingQuestionId,
    lastError: s.lastError,
    progress: {
      answered: answered.length,
      correct: answered.filter((q) => q.correct).length,
      total: s.topic ? s.topic.questionCount : 0,
      generated: s.questions.length,
    },
    answers: answered.map((q) => q.correct), // for the progress strip
    history: s.history,
  };
}

module.exports = { load, get, save, update, setApiKey, getApiKey, publicState };

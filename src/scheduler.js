// scheduler.js — The learning engine: topic lifecycle, question buffer and the question timer.
const store = require('./store');
const groq = require('./groq');

// The delay between an answer and the next question is chosen by the user (Settings → "New question every").
// LEARN_INTERVAL_MS (used by `npm run dev` and the tests) overrides it.
const ENV_INTERVAL_MS = Number(process.env.LEARN_INTERVAL_MS) || 0;
const MIN_MINUTES = 5;
const MAX_MINUTES = 24 * 60;
const TICK_MS = ENV_INTERVAL_MS ? Math.min(60 * 1000, Math.max(5000, ENV_INTERVAL_MS / 6)) : 30 * 1000;
const LOW_BUFFER = 3; // fetch more questions when fewer than this remain

function intervalMs() {
  if (ENV_INTERVAL_MS) return ENV_INTERVAL_MS;
  const m = Number(store.get().settings.intervalMinutes);
  return (Number.isFinite(m) && m >= MIN_MINUTES && m <= MAX_MINUTES ? m : 60) * 60 * 1000;
}

const resumeDelayMs = () => Math.min(60 * 1000, intervalMs());

function setIntervalMinutes(minutes) {
  const m = Math.round(Number(minutes));
  if (!Number.isFinite(m) || m < MIN_MINUTES || m > MAX_MINUTES) {
    throw new Error(`Choose between ${MIN_MINUTES} minutes and 24 hours.`);
  }
  const old = intervalMs();
  store.update((s) => {
    s.settings.intervalMinutes = m;
    // A question already scheduled moves too: it now comes <new delay> after the last answer.
    if (!ENV_INTERVAL_MS && s.nextDueAt && s.nextDueAt > Date.now()) {
      s.nextDueAt = Math.max(Date.now(), s.nextDueAt - old + m * 60 * 1000);
    }
  });
  changed();
  tick().catch(() => {});
  return m;
}

let timer = null;
let generating = null; // promise guard: only one Groq batch request at a time
let generatingFor = null; // startedAt of the topic the in-flight batch belongs to
let hooks = { notify: () => {}, onChange: () => {} };

function init(h) {
  hooks = { ...hooks, ...h };
  clearInterval(timer);
  timer = setInterval(() => tick().catch(() => {}), TICK_MS);
  timer.unref?.(); // the tray keeps the app alive; this lets tests exit cleanly
  tick().catch(() => {});
}

function changed() {
  hooks.onChange(store.publicState());
}

function credentials() {
  const apiKey = store.getApiKey();
  const { model } = store.get().settings;
  if (!apiKey) throw new Error('Add your Groq API key in Settings first.');
  if (!model) throw new Error('Add a model name in Settings first.');
  return { apiKey, model };
}

function setError(err) {
  store.update((s) => {
    s.lastError = err ? String(err.message || err) : null;
  });
  changed();
}

// Keeps a few unanswered questions ready so the hourly notification never waits on the network.
async function ensureBuffer() {
  const s = store.get();
  if (!s.topic) return;
  const unanswered = s.questions.filter((q) => !q.answered).length;
  const remainingToGenerate = s.topic.questionCount - s.questions.length;
  if (unanswered >= LOW_BUFFER || remainingToGenerate <= 0) return;
  if (generating) {
    // A batch for an older topic is still in flight: wait for it, then fetch for the current topic.
    if (generatingFor === s.topic.startedAt) return generating;
    return generating.then(() => ensureBuffer());
  }

  const topicStartedAt = s.topic.startedAt;
  generatingFor = topicStartedAt;
  generating = (async () => {
    try {
      const batch = await groq.generateBatch({
        ...credentials(),
        topic: s.topic,
        existing: s.questions,
        count: Math.min(groq.BATCH_SIZE, remainingToGenerate),
      });
      store.update((st) => {
        // Topic changed while we were waiting? Drop the stale batch.
        if (!st.topic || st.topic.startedAt !== topicStartedAt) return;
        const seen = new Set(st.questions.map((q) => q.question.toLowerCase()));
        for (const q of batch) {
          if (seen.has(q.question.toLowerCase())) continue;
          if (st.questions.length >= st.topic.questionCount) break;
          seen.add(q.question.toLowerCase());
          st.questions.push({ id: `${topicStartedAt}-${st.questions.length}`, ...q, answered: false });
        }
        st.lastError = null;
      });
      changed();
    } catch (err) {
      // Only report errors for the topic that is still current.
      const cur = store.get().topic;
      if (cur && cur.startedAt === topicStartedAt) setError(err);
    } finally {
      generating = null;
      generatingFor = null;
    }
  })();
  return generating;
}

function nextQuestion() {
  return store.get().questions.find((q) => !q.answered) || null;
}

function sendNotification(q, reminder = false) {
  const s = store.get();
  const n = s.questions.filter((x) => x.answered).length + 1;
  hooks.notify({
    title: reminder ? `Still waiting · ${s.topic.title}` : `Question ${n}/${s.topic.questionCount} · ${s.topic.title}`,
    body: q.question,
    questionId: q.id,
  });
}

function complete() {
  const s = store.get();
  const answered = s.questions.filter((q) => q.answered);
  const correct = answered.filter((q) => q.correct).length;
  store.update((st) => {
    st.status = 'done';
    st.pendingQuestionId = null;
    st.nextDueAt = null;
  });
  hooks.notify({
    title: `Topic complete · ${s.topic.title}`,
    body: `You got ${correct}/${answered.length} right. Open MindPing to pick a new topic or keep going.`,
    questionId: null,
  });
  changed();
}

async function tick() {
  const s = store.get();
  if (s.status !== 'running' || !s.topic) return;
  const now = Date.now();

  // Question already sent but not answered: remind once per interval, never stack.
  if (s.pendingQuestionId) {
    if (s.lastNotifiedAt && now - s.lastNotifiedAt >= intervalMs()) {
      const q = s.questions.find((x) => x.id === s.pendingQuestionId);
      if (q && !q.answered) {
        store.update((st) => (st.lastNotifiedAt = now));
        sendNotification(q, true);
      }
    }
    ensureBuffer();
    return;
  }

  if (s.nextDueAt && now < s.nextDueAt) {
    ensureBuffer();
    return;
  }

  let q = nextQuestion();
  if (!q) {
    if (s.questions.length >= s.topic.questionCount) return complete();
    await ensureBuffer();
    // The state may have changed while waiting (paused, stopped, or another tick sent a question).
    const s2 = store.get();
    if (s2.status !== 'running' || !s2.topic || s2.pendingQuestionId) return;
    q = nextQuestion();
    if (!q) return; // network error: retry on next tick
  }
  store.update((st) => {
    st.pendingQuestionId = q.id;
    st.lastNotifiedAt = now;
  });
  sendNotification(q);
  changed();
  ensureBuffer();
}

function archiveCurrent() {
  const s = store.get();
  if (!s.topic) return;
  const answered = s.questions.filter((q) => q.answered);
  if (!answered.length) return;
  s.history.unshift({
    title: s.topic.title,
    total: answered.length,
    correct: answered.filter((q) => q.correct).length,
    finishedAt: Date.now(),
  });
  s.history = s.history.slice(0, 20);
}

async function startTopic(text) {
  const topicText = String(text || '').trim();
  if (!topicText) throw new Error('Type a topic first.');
  const creds = credentials();
  if (store.get().status === 'planning') throw new Error('A topic is already being prepared.');

  // Keep the current topic so a failed switch (bad key, rate limit…) does not wipe the user's progress.
  const prev = (({ topic, questions, status, pendingQuestionId, nextDueAt, history }) =>
    structuredClone({ topic, questions, status, pendingQuestionId, nextDueAt, history }))(store.get());

  store.update((s) => {
    archiveCurrent();
    s.status = 'planning';
    s.topic = null;
    s.questions = [];
    s.pendingQuestionId = null;
    s.nextDueAt = null;
    s.lastError = null;
  });
  changed();

  try {
    const plan = await groq.planTopic({ ...creds, topic: topicText });
    store.update((s) => {
      s.topic = { ...plan, query: topicText, startedAt: Date.now() };
    });
    await ensureBuffer();
    if (!store.get().questions.length) throw new Error(store.get().lastError || 'No questions were generated.');
    store.update((s) => {
      s.status = 'running';
      s.nextDueAt = Date.now(); // first question right away
    });
    changed();
    await tick();
  } catch (err) {
    store.update((s) => Object.assign(s, prev));
    setError(err);
    throw err;
  }
}

function answer(questionId, chosen) {
  const s = store.get();
  const q = s.questions.find((x) => x.id === questionId);
  if (!q) throw new Error('Question not found.');
  if (!Number.isInteger(chosen) || chosen < 0 || chosen >= q.options.length) throw new Error('Invalid answer.');
  if (!q.answered) {
    store.update((st) => {
      const qq = st.questions.find((x) => x.id === questionId);
      qq.answered = true;
      qq.chosen = chosen;
      qq.correct = chosen === qq.answerIndex;
      qq.answeredAt = Date.now();
      if (st.pendingQuestionId === questionId) st.pendingQuestionId = null;
      st.nextDueAt = Date.now() + intervalMs(); // the next one comes <chosen delay> after this answer
    });
  }
  const after = store.get();
  const allDone = after.questions.filter((x) => x.answered).length >= after.topic.questionCount;
  // Also complete when the last answer comes in while paused (e.g. from an older notification).
  if (allDone && (after.status === 'running' || after.status === 'paused')) complete();
  else {
    changed();
    ensureBuffer();
  }
  const qq = after.questions.find((x) => x.id === questionId);
  return { correct: qq.correct, answerIndex: qq.answerIndex, explanation: qq.explanation, nextDueAt: after.nextDueAt, done: allDone };
}

function pause() {
  store.update((s) => {
    if (s.status === 'running') s.status = 'paused';
  });
  changed();
}

function resume() {
  store.update((s) => {
    if (s.status !== 'paused') return;
    s.status = 'running';
    s.pendingQuestionId = null; // the unanswered question will simply be sent again
    s.nextDueAt = Date.now() + resumeDelayMs();
  });
  changed();
}

function moreQuestions() {
  store.update((s) => {
    if (!s.topic || s.status === 'planning') return;
    s.topic.questionCount += groq.BATCH_SIZE;
    // Only a finished topic restarts right away; a paused/running one keeps its schedule.
    if (s.status === 'done') {
      s.status = 'running';
      s.nextDueAt = Date.now();
    }
  });
  changed();
  ensureBuffer()
    .then(() => tick())
    .catch(() => {});
}

function stopTopic() {
  store.update((s) => {
    archiveCurrent();
    s.status = 'idle';
    s.topic = null;
    s.questions = [];
    s.pendingQuestionId = null;
    s.nextDueAt = null;
  });
  changed();
}

function askNow() {
  store.update((s) => {
    if (s.status === 'running' && !s.pendingQuestionId) s.nextDueAt = Date.now();
  });
  return tick();
}

function getQuestion(id) {
  const s = store.get();
  const q = (id && s.questions.find((x) => x.id === id)) || s.questions.find((x) => x.id === s.pendingQuestionId);
  if (!q) return null;
  const index = s.questions.indexOf(q) + 1;
  // The correct answer is only revealed after the user answers.
  const base = { id: q.id, question: q.question, options: q.options, subtopic: q.subtopic, index, total: s.topic.questionCount, topic: s.topic.title };
  return q.answered ? { ...base, answered: true, chosen: q.chosen, answerIndex: q.answerIndex, explanation: q.explanation, correct: q.correct } : base;
}

module.exports = { init, tick, startTopic, answer, pause, resume, moreQuestions, stopTopic, askNow, getQuestion, setIntervalMinutes, intervalMs };

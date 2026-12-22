// settings.js — Logic of the main window: Groq settings, topic start/pause/resume/change, progress.
const api = window.mindping;
const $ = (id) => document.getElementById(id);

let state = null;
let changing = false; // true while the user is typing a replacement topic

function show(el, on) {
  el.hidden = !on;
}

function setMsg(id, text, kind) {
  const el = $(id);
  el.textContent = text || '';
  el.className = 'msg' + (kind ? ` ${kind}` : '');
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function statusText(s) {
  if (s.status === 'planning') return 'Preparing your questions…';
  if (s.status === 'paused') return 'Paused. Your progress is saved.';
  if (s.status === 'done') return `Topic complete. You got ${s.progress.correct} of ${s.progress.answered} right.`;
  if (s.status === 'running') {
    if (s.pendingQuestionId) return 'A question is waiting for you.';
    if (s.nextDueAt) return `Next question at ${fmtTime(s.nextDueAt)}.`;
  }
  return '';
}

async function renderTicks(s) {
  // One tick per planned question: moss = right, brick = wrong, blue = waiting now.
  const ticks = $('ticks');
  ticks.replaceChildren();
  const total = s.progress.total;
  const answers = s.answers || [];
  for (let i = 0; i < total; i++) {
    const t = document.createElement('span');
    t.className = 'tick';
    if (answers[i] === true) t.classList.add('right');
    else if (answers[i] === false) t.classList.add('wrong');
    else if (i === answers.length && s.pendingQuestionId) t.classList.add('now');
    ticks.appendChild(t);
  }
}

function render(s) {
  state = s;
  const hasTopic = !!s.topic && s.status !== 'idle';
  show($('no-topic'), !hasTopic || changing);
  show($('has-topic'), hasTopic && !changing);
  show($('cancel-change-btn'), hasTopic && changing);
  $('start-btn').textContent = hasTopic && changing ? 'Switch to this topic' : 'Start learning';

  const planning = s.status === 'planning';
  $('start-btn').disabled = planning;
  $('topic-input').disabled = planning;
  if (planning) setMsg('topic-msg', 'Sizing up the topic and writing your first questions…');

  if (hasTopic) {
    $('topic-title').textContent = s.topic.title;
    const breadth = { narrow: 'Focused topic', medium: 'Medium topic', broad: 'Broad topic' }[s.topic.breadth] || '';
    $('topic-meta').textContent = `${breadth}, ${s.progress.total} questions`;
    $('score').textContent = s.progress.answered
      ? `${s.progress.answered} answered, ${s.progress.correct} right`
      : 'No answers yet';
    $('status').textContent = statusText(s);
    renderTicks(s);
    show($('answer-btn'), s.status === 'running');
    show($('pause-btn'), s.status === 'running');
    show($('resume-btn'), s.status === 'paused');
    show($('more-btn'), s.status === 'done');
  }

  if (s.lastError) setMsg('run-msg', s.lastError, 'err');
  else setMsg('run-msg', '');

  if (document.activeElement !== $('model-input')) $('model-input').value = s.model || '';
  $('key-input').placeholder = s.hasApiKey ? 'Saved — paste a new key to replace it' : 'gsk_…';
  $('login-check').checked = !!s.openAtLogin;
  renderInterval(s.intervalMinutes);

  show($('history-section'), s.history && s.history.length > 0);
  $('history').replaceChildren(
    ...(s.history || []).map((h) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = h.title;
      const score = document.createElement('span');
      score.className = 'muted';
      score.textContent = `${h.correct}/${h.total}`;
      li.append(name, score);
      return li;
    }),
  );
}

async function run(btn, fn, msgId) {
  btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    if (msgId) setMsg(msgId, e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

// ---- Groq connection ----
$('save-btn').addEventListener('click', () =>
  run($('save-btn'), async () => {
    const s = await api.saveSettings({ apiKey: $('key-input').value, model: $('model-input').value });
    $('key-input').value = '';
    setMsg('conn-msg', 'Saved.', 'ok');
    render(await api.getState());
    return s;
  }, 'conn-msg'),
);

$('test-btn').addEventListener('click', () =>
  run($('test-btn'), async () => {
    setMsg('conn-msg', 'Testing…');
    await api.testConnection({ apiKey: $('key-input').value, model: $('model-input').value });
    setMsg('conn-msg', 'Connected. The key and model work.', 'ok');
  }, 'conn-msg'),
);

// ---- Rhythm (delay between questions) ----
function fmtMinutes(m) {
  const h = Math.floor(m / 60);
  const min = m % 60;
  if (!h) return `${min} min`;
  return min ? `${h} h ${min} min` : `${h} h`;
}

function renderInterval(minutes) {
  const sel = $('interval-select');
  if (!minutes || document.activeElement === sel) return;
  const preset = [...sel.options].some((o) => o.value === String(minutes));
  if (preset) {
    sel.value = String(minutes);
    if (!$('custom-interval').contains(document.activeElement)) show($('custom-interval'), false);
  } else {
    sel.value = 'custom';
    show($('custom-interval'), true);
    if (!$('custom-interval').contains(document.activeElement)) {
      $('custom-hours').value = Math.floor(minutes / 60);
      $('custom-minutes').value = minutes % 60;
    }
  }
}

async function applyInterval(minutes) {
  try {
    const m = await api.setIntervalMinutes(minutes);
    setMsg('interval-msg', `Saved. A new question ${fmtMinutes(m)} after each answer.`, 'ok');
  } catch (e) {
    setMsg('interval-msg', e.message, 'err');
  }
}

$('interval-select').addEventListener('change', (e) => {
  if (e.target.value === 'custom') {
    const cur = (state && state.intervalMinutes) || 60;
    $('custom-hours').value = Math.floor(cur / 60);
    $('custom-minutes').value = cur % 60;
    show($('custom-interval'), true);
    $('custom-hours').focus();
    return;
  }
  show($('custom-interval'), false);
  applyInterval(Number(e.target.value));
});

$('custom-save').addEventListener('click', () => {
  const h = Number($('custom-hours').value) || 0;
  const m = Number($('custom-minutes').value) || 0;
  applyInterval(h * 60 + m);
});

$('keys-link').addEventListener('click', () => api.openExternal('https://console.groq.com/keys'));
$('login-check').addEventListener('change', (e) => api.setOpenAtLogin(e.target.checked));

// ---- Topic ----
async function start() {
  if ($('start-btn').disabled) return; // Enter pressed while a start is already in progress
  const text = $('topic-input').value.trim();
  if (!text) return setMsg('topic-msg', 'Type a topic first.', 'err');
  if (!state || !state.hasApiKey) return setMsg('topic-msg', 'Save your Groq API key below first.', 'err');
  changing = false;
  setMsg('topic-msg', '');
  await run($('start-btn'), async () => {
    await api.startTopic(text);
    $('topic-input').value = '';
    setMsg('topic-msg', '');
  }, 'topic-msg');
  render(await api.getState());
}
$('start-btn').addEventListener('click', start);
$('topic-input').addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && start());

$('answer-btn').addEventListener('click', () => run($('answer-btn'), () => api.askNow(), 'run-msg'));
$('pause-btn').addEventListener('click', () => run($('pause-btn'), () => api.pause(), 'run-msg'));
$('resume-btn').addEventListener('click', () => run($('resume-btn'), () => api.resume(), 'run-msg'));
$('more-btn').addEventListener('click', () => run($('more-btn'), () => api.moreQuestions(), 'run-msg'));
$('change-btn').addEventListener('click', () => {
  changing = true;
  render(state);
  $('topic-input').focus();
});
$('cancel-change-btn').addEventListener('click', () => {
  changing = false;
  setMsg('topic-msg', '');
  render(state);
});

api.onState(render);
api.getState().then(render);

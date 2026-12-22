// main.js — Electron main process: tray icon, windows, notifications and IPC bridge.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, shell } = require('electron');
const path = require('path');
const store = require('./store');
const scheduler = require('./scheduler');
const groq = require('./groq');

const APP_ID = 'com.mindping.app';
const ASSETS = path.join(__dirname, '..', 'assets');

let tray = null;
let settingsWin = null;
let quizWin = null;
let quitting = false;
const liveNotifications = new Set(); // keep references so click handlers aren't garbage-collected

// Only one MindPing at a time; a second launch just focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => openSettings());
  app.whenReady().then(boot);
}

// Windows only shows toasts from an app ID that a Start-menu shortcut registers. The installer creates that
// shortcut for APP_ID; when running from source (npm start / npm run dev) there is none, so Windows would
// silently drop every notification. In that case use the Electron executable path, which Windows accepts.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);

function boot() {
  store.load();
  createTray();
  scheduler.init({ notify, onChange: broadcast });

  const s = store.get();
  if (!s.settings.apiKeyEnc || !s.topic) openSettings(); // first launch: show setup

  if (app.isPackaged) {
    try {
      require('electron-updater').autoUpdater.checkForUpdatesAndNotify();
    } catch {
      /* updates are optional */
    }
  }
}

// ---------- Windows ----------
function baseWindow(opts) {
  const win = new BrowserWindow({
    show: false,
    resizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f1115',
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    ...opts,
  });
  win.once('ready-to-show', () => win.show());
  // External links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  // Closing hides to tray; the app keeps running in the background.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  return win;
}

function openSettings() {
  if (!settingsWin) {
    settingsWin = baseWindow({ width: 460, height: 720, title: 'MindPing' });
    settingsWin.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'));
  } else {
    settingsWin.show();
    settingsWin.focus();
  }
}

function openQuiz(questionId) {
  if (!quizWin) {
    quizWin = baseWindow({ width: 480, height: 680, title: 'MindPing · Quiz' });
    quizWin.loadFile(path.join(__dirname, '..', 'renderer', 'quiz.html'), {
      query: questionId ? { id: questionId } : {},
    });
  } else {
    quizWin.webContents.send('quiz:show', questionId || null);
    quizWin.show();
  }
  quizWin.focus();
}

function broadcast(state) {
  for (const w of [settingsWin, quizWin]) if (w && !w.isDestroyed()) w.webContents.send('state', state);
  refreshTray(state);
}

// ---------- Notifications ----------
function notify({ title, body, questionId }) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title,
    body: questionId ? `${body}\n\nClick to answer` : body,
    icon: path.join(ASSETS, 'icon.png'),
    silent: false,
  });
  liveNotifications.add(n);
  n.on('click', () => (questionId ? openQuiz(questionId) : openSettings()));
  n.on('close', () => liveNotifications.delete(n));
  n.on('failed', (_e, error) => console.error('[MindPing] notification failed:', error)); // Windows only
  n.show();
  setTimeout(() => liveNotifications.delete(n), 6 * 60 * 60 * 1000);
}

// ---------- Tray ----------
function trayImage() {
  const file = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const img = nativeImage.createFromPath(path.join(ASSETS, file));
  return img.isEmpty() ? nativeImage.createFromPath(path.join(ASSETS, 'icon.png')).resize({ width: 16 }) : img;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('MindPing');
  tray.on('click', () => openSettings());
  refreshTray(store.publicState());
}

function statusLabel(s) {
  switch (s.status) {
    case 'running':
      if (s.pendingQuestionId) return 'A question is waiting for you';
      return s.nextDueAt ? `Next question at ${new Date(s.nextDueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Running';
    case 'paused':
      return 'Paused';
    case 'planning':
      return 'Preparing questions…';
    case 'done':
      return 'Topic complete 🎉';
    default:
      return 'No topic yet';
  }
}

const INTERVAL_PRESETS = [15, 30, 45, 60, 90, 120, 180, 240];

// Presets, plus the user's custom value if it isn't one of them.
function intervalChoices(current) {
  const list = INTERVAL_PRESETS.includes(current) || !current ? INTERVAL_PRESETS : [...INTERVAL_PRESETS, current];
  return [...list].sort((a, b) => a - b);
}

function formatMinutes(m) {
  if (!m) return '';
  const h = Math.floor(m / 60);
  const min = m % 60;
  if (!h) return `${min} min`;
  return min ? `${h} h ${min} min` : `${h} h`;
}

function refreshTray(s) {
  if (!tray) return;
  const topicLine = s.topic ? `${s.topic.title} — ${s.progress.answered}/${s.progress.total}` : 'MindPing';
  tray.setToolTip(`MindPing · ${statusLabel(s)}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: topicLine, enabled: false },
      { label: statusLabel(s), enabled: false },
      { type: 'separator' },
      { label: 'Answer now', visible: s.status === 'running', click: () => (s.pendingQuestionId ? openQuiz(s.pendingQuestionId) : scheduler.askNow()) },
      { label: 'Pause learning', visible: s.status === 'running', click: () => scheduler.pause() },
      { label: 'Resume learning', visible: s.status === 'paused', click: () => scheduler.resume() },
      { label: 'Open MindPing / change topic', click: () => openSettings() },
      { type: 'separator' },
      {
        label: `New question every: ${formatMinutes(s.intervalMinutes)}`,
        submenu: intervalChoices(s.intervalMinutes).map((m) => ({
          label: formatMinutes(m),
          type: 'radio',
          checked: m === s.intervalMinutes,
          click: () => scheduler.setIntervalMinutes(m),
        })),
      },
      {
        label: 'Start at login',
        type: 'checkbox',
        checked: !!s.openAtLogin,
        click: (item) => setOpenAtLogin(item.checked),
      },
      {
        label: 'Send a test notification',
        click: () => notify({ title: 'MindPing', body: 'Notifications work. Your questions will appear like this.', questionId: null }),
      },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

function setOpenAtLogin(on) {
  app.setLoginItemSettings({ openAtLogin: !!on });
  store.update((s) => (s.settings.openAtLogin = !!on));
  broadcast(store.publicState());
}

// ---------- IPC (called from renderer via preload.js) ----------
const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

handle('state:get', () => store.publicState());
handle('settings:save', ({ apiKey, model }) => {
  if (typeof apiKey === 'string' && apiKey.trim()) store.setApiKey(apiKey.trim());
  if (typeof model === 'string' && model.trim()) store.update((s) => (s.settings.model = model.trim()));
  broadcast(store.publicState());
  return store.publicState();
});
handle('settings:test', async ({ apiKey, model }) => {
  const key = (apiKey && apiKey.trim()) || store.getApiKey();
  const m = (model && model.trim()) || store.get().settings.model;
  if (!key) throw new Error('Enter an API key first.');
  if (!m) throw new Error('Enter a model name first.');
  await groq.testConnection({ apiKey: key, model: m });
  return true;
});
handle('settings:openAtLogin', (on) => setOpenAtLogin(on));
handle('settings:interval', (minutes) => scheduler.setIntervalMinutes(minutes));
handle('topic:start', (text) => scheduler.startTopic(text));
handle('topic:pause', () => scheduler.pause());
handle('topic:resume', () => scheduler.resume());
handle('topic:stop', () => scheduler.stopTopic());
handle('topic:more', () => scheduler.moreQuestions());
handle('topic:askNow', async () => {
  const s = store.get();
  if (s.pendingQuestionId) return openQuiz(s.pendingQuestionId);
  await scheduler.askNow();
  const id = store.get().pendingQuestionId;
  if (id) openQuiz(id);
});
handle('quiz:get', (id) => scheduler.getQuestion(id));
handle('quiz:answer', ({ id, chosen }) => scheduler.answer(id, chosen));
handle('quiz:close', () => quizWin && quizWin.hide());
handle('app:openSettings', () => openSettings());
handle('app:openExternal', (url) => {
  if (/^https:\/\//.test(url)) shell.openExternal(url);
});

app.on('before-quit', () => (quitting = true));
app.on('window-all-closed', () => {
  /* stay alive in the tray */
});

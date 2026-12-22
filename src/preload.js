// preload.js — The only bridge between the web pages and Electron.
// Exposes a small, explicit API on window.mindping (no Node.js access in the pages).
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

contextBridge.exposeInMainWorld('mindping', {
  getState: () => call('state:get'),
  saveSettings: (s) => call('settings:save', s),
  testConnection: (s) => call('settings:test', s),
  setOpenAtLogin: (on) => call('settings:openAtLogin', on),
  setIntervalMinutes: (minutes) => call('settings:interval', minutes),
  startTopic: (text) => call('topic:start', text),
  pause: () => call('topic:pause'),
  resume: () => call('topic:resume'),
  stopTopic: () => call('topic:stop'),
  moreQuestions: () => call('topic:more'),
  askNow: () => call('topic:askNow'),
  getQuestion: (id) => call('quiz:get', id),
  answer: (id, chosen) => call('quiz:answer', { id, chosen }),
  closeQuiz: () => call('quiz:close'),
  openSettings: () => call('app:openSettings'),
  openExternal: (url) => call('app:openExternal', url),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onShowQuestion: (cb) => ipcRenderer.on('quiz:show', (_e, id) => cb(id)),
});

// ipc.test.js — Static checks: preload channels match main.js handlers, and the renderer never injects HTML.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const preload = read('src/preload.js');
const main = read('src/main.js');
const all = (re, src) => new Set([...src.matchAll(re)].map((m) => m[1]));

test('every invoke channel in preload.js has a handler in main.js, and vice versa', () => {
  const invoked = all(/call\('([^']+)'/g, preload);
  const handled = all(/\bhandle\('([^']+)'/g, main);
  assert.ok(invoked.size >= 10, 'parsed the preload channels');
  assert.deepStrictEqual([...invoked].sort(), [...handled].sort());
});

test('every event the renderer listens to is sent by main.js', () => {
  const listened = all(/ipcRenderer\.on\('([^']+)'/g, preload);
  const sent = all(/webContents\.send\('([^']+)'/g, main);
  assert.deepStrictEqual([...listened].sort(), [...sent].sort());
});

test('windows are sandboxed with context isolation and no node integration', () => {
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
});

test('renderer never writes HTML from data (textContent only) and has a strict CSP', () => {
  for (const f of ['renderer/settings.js', 'renderer/quiz.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, f);
  }
  for (const f of ['renderer/settings.html', 'renderer/quiz.html']) {
    assert.match(read(f), /Content-Security-Policy" content="default-src 'self'; script-src 'self'/, f);
  }
});

test('openExternal only allows https links', () => {
  assert.match(main, /app:openExternal[\s\S]{0,80}\^https:/);
});

// build-guide.js — Builds docs/guide-du-projet.pdf from docs/guide-source.html.
// Code excerpts are pulled from the real source files at build time, so the guide never goes stale.
// Run: npx electron tools/build-guide.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// <pre class="code" data-file="src/x.js" data-start="text" data-end="text|=exact line"></pre>
function excerpt(file, start, end) {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r/g, '').split('\n');
  const from = lines.findIndex((l) => l.includes(start));
  if (from < 0) throw new Error(`Excerpt start not found in ${file}: ${start}`);
  let to = from;
  if (end) {
    const exact = end.startsWith('=');
    const needle = exact ? end.slice(1) : end;
    to = lines.findIndex((l, i) => i > from && (exact ? l === needle : l.includes(needle)));
    if (to < 0) throw new Error(`Excerpt end not found in ${file}: ${end}`);
  }
  return { code: lines.slice(from, to + 1).join('\n'), line: from + 1 };
}

function render() {
  let html = fs.readFileSync(path.join(DOCS, 'guide-source.html'), 'utf8');
  html = html.replace(
    /<pre class="code" data-file="([^"]+)" data-start="([^"]+)"(?: data-end="([^"]*)")?><\/pre>/g,
    (_m, file, start, end) => {
      const unq = (s) => s && s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      const { code, line } = excerpt(file, unq(start), unq(end));
      return `<figure class="code"><figcaption>${file} <span>ligne ${line}</span></figcaption><pre>${escape(code)}</pre></figure>`;
    },
  );
  return html;
}

app.whenReady().then(async () => {
  try {
    const tmp = path.join(DOCS, '.guide-build.html');
    fs.writeFileSync(tmp, render());
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await win.loadFile(tmp);
    const pdf = await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;font:8px sans-serif;color:#7a8692;padding:0 40px;display:flex;justify-content:space-between">' +
        '<span>MindPing — Guide du projet</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    });
    fs.writeFileSync(path.join(DOCS, 'guide-du-projet.pdf'), pdf);
    fs.unlinkSync(tmp);
    console.log('Wrote docs/guide-du-projet.pdf');
    app.exit(0);
  } catch (err) {
    console.error(err.message);
    app.exit(1);
  }
});

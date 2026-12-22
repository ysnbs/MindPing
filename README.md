<p align="center">
  <img src="assets/icon.png" width="96" alt="MindPing icon" />
</p>

<h1 align="center">MindPing</h1>

<p align="center">One quiz question at your own pace, instead of another scroll.</p>

---

## What it is

MindPing is a small desktop app that lives in your system tray and helps fight "brain rot".
You choose a topic you want to learn (for example *Photosynthesis*, *Roman history* or *SQL joins*).
MindPing asks an AI model (through the **Groq API**) to:

1. **Size the topic**: decide whether it is narrow, medium or broad, and pick a matching number of questions (10–15, 20–30 or 40–60).
2. **Write multiple-choice questions (MCQs)** that go from basics to advanced, in small batches.

You then get **one question as a system notification**. Click it, answer in a small quiz window, and see right away whether you were right, with a short explanation.
**The next question arrives one hour after you answer** by default. You choose the delay: 15 min, 30 min, 1 h, 1 h 30, 2 h… or any custom value. You can pause, resume or change the topic at any time.

| Settings & progress | Question | After answering |
|---|---|---|
| ![Settings](docs/screenshots/settings.png) | ![Quiz](docs/screenshots/quiz.png) | ![Answered](docs/screenshots/quiz-answered.png) |

## Features

- Topic → AI-generated MCQ course, sized to how big the topic is
- Native notifications on Windows, macOS and Linux; click to open the quiz
- Next question **after the delay you choose** (15 min → 24 h, default 1 h), counted from your answer. Change it in Settings → Rhythm or from the tray menu.
- Unanswered questions get one reminder per delay and never pile up.
- Pause / Resume / Change topic / "10 more questions" from the window or the tray menu
- Progress strip (one mark per question: right, wrong or waiting) and history of past topics
- Keyboard: `A`–`D` or `1`–`4` to answer, `Esc` to close
- Bring your own key: your Groq API key and model name, stored **encrypted** on your computer
- Light & dark theme (follows the system), start-at-login option, auto-updates from GitHub Releases

## How to use it

No coding needed. Just download the app.

### 1. Get a free Groq key (once)
1. Go to <https://console.groq.com/keys> and create a free account.
2. Click **Create API Key** and copy the key (it starts with `gsk_`).

### 2. Download and install
Open the **[Releases page](https://github.com/ysnbs/MindPing/releases/latest)** and download the file for your computer:

| Your computer | File | How to install |
|---|---|---|
| **Windows** | `MindPing-Setup-x.y.z.exe` | Open it. If Windows shows *"Windows protected your PC"*, click **More info → Run anyway**, then follow the installer. |
| **Mac** (Apple Silicon: M1, M2, M3, M4) | `MindPing-x.y.z-arm64.dmg` | Open it and drag MindPing into **Applications**. The first time macOS blocks it: open **System Settings → Privacy & Security** and click **Open Anyway**. If macOS says the app *"is damaged"*, run `xattr -cr /Applications/MindPing.app` in Terminal. |
| **Linux** | `MindPing-x.y.z.AppImage` | Run `chmod +x MindPing-*.AppImage`, then open the file. |

> The warnings appear because the app isn't code-signed (signing costs money). The app is open source, so you can read all of its code here.

### 3. First launch
1. Paste your **Groq API key**.
2. Check the **model name**; `llama-3.3-70b-versatile` works well.
3. Click **Test connection**, then **Save**.

### 4. Learn
1. Type a topic, for example *Photosynthesis*, *Roman history* or *SQL joins*, and click **Start learning**.
2. A **notification** arrives with the first question. Click it to open the quiz.
3. Pick an answer with the mouse, or press `A`–`D` or `1`–`4`. You see right away whether you were right, with a short explanation.
4. The next question arrives **after the delay you chose** (1 hour by default).
5. Closing the window doesn't stop MindPing. It keeps running in the **tray**: the small blue icon at the bottom-right on Windows, or in the menu bar on Mac.

### 5. Controls
You'll find these in the window, or by right-clicking the tray icon:

| Control | What it does |
|---|---|
| **Rhythm → New question every** | Choose 15 min, 30 min, 45 min, 1 h, 1 h 30, 2 h, 3 h or 4 h, or **Custom…** for any delay from 5 min to 24 h. |
| **Pause / Resume** | Stop the questions and continue later. Your progress is kept. |
| **Change topic** | Start a new topic. The old score goes into *Past topics*. |
| **Answer now** | Get the next question without waiting. |
| **10 more questions** | Shown when a topic is finished: keep going on the same topic. |
| **Start at login** | Launch MindPing automatically when you sign in. |

MindPing updates itself when a new version is released.

## Architecture

```
┌──────────────────────────── Electron main process (Node.js) ───────────────────────────┐
│                                                                                        │
│  main.js ── tray menu, windows, notifications, IPC handlers                            │
│     │                                                                                  │
│     ├── scheduler.js ── learning engine: topic lifecycle, 1-minute tick,               │
│     │        │          "next question = answer + chosen delay", pause/resume, completion  │
│     │        ├── groq.js ──── HTTPS ───►  Groq API (OpenAI-compatible chat endpoint)    │
│     │        └── store.js ── JSON file in userData + API key encrypted (safeStorage)   │
│     │                                                                                  │
│     └── preload.js ── contextBridge: exposes a small window.mindping API               │
└──────────────────────────────────────┬─────────────────────────────────────────────────┘
                                       │ IPC (invoke / events)
              ┌────────────────────────┴───────────────────────┐
              ▼                                                ▼
   renderer/settings.html + .js                     renderer/quiz.html + .js
   key, model, topic, progress, controls            one question, 4 options, feedback
```

**How one question travels:**
`Start learning` → `groq.planTopic()` sizes the topic → `groq.generateBatch()` writes 10 questions → `store` saves them →
`scheduler.tick()` sees the question is due → `main.notify()` shows a notification → you click it → `quiz.html` opens →
you answer → `scheduler.answer()` grades it and sets `nextDueAt = now + chosen delay` (1 h by default) → when few questions are left, the next batch is fetched in the background.

### Project structure

| Path | Role |
|---|---|
| `package.json` | Dependencies, scripts (`start`, `dev`, `test`, `dist`) and the electron-builder config |
| `src/main.js` | Electron entry point: single-instance lock, tray, windows, notifications, IPC handlers, auto-update |
| `src/preload.js` | Secure bridge between the pages and Electron (`contextIsolation`, no Node.js in the pages) |
| `src/scheduler.js` | Learning engine: start/pause/resume/change topic, the question timer and the user-chosen delay, the question buffer, completion |
| `src/groq.js` | Groq API calls: `testConnection`, `planTopic`, `generateBatch`, plus JSON validation of each question |
| `src/store.js` | Saves state to `mindping-state.json` (atomic writes) and encrypts the API key |
| `renderer/settings.*` | Main window: Groq connection, topic, progress strip, controls, history |
| `renderer/quiz.*` | Quiz popup: question, A–D options, correct/wrong feedback and explanation |
| `renderer/styles.css` | Shared design (light and dark) |
| `assets/` | App and tray icons (generated by `tools/make-icons.js`) |
| `test/engine.test.js` | Engine tests with Electron and Groq faked (no network needed) |
| `.github/workflows/release.yml` | CI: builds Windows/macOS/Linux installers when a `v*` tag is pushed and publishes them to GitHub Releases |

## Tech stack

| | |
|---|---|
| **Electron 33** | Desktop app with HTML/CSS/JS, tray, native notifications |
| **Vanilla JS / HTML / CSS** | No framework and no build step |
| **Groq API** | Fast LLM inference; OpenAI-compatible `chat/completions` with JSON mode |
| **Electron safeStorage** | Encrypts the API key with the OS keychain (DPAPI on Windows, Keychain on macOS) |
| **electron-builder** | Windows (NSIS), macOS (DMG) and Linux (AppImage) installers |
| **electron-updater** | Auto-update from GitHub Releases |
| **GitHub Actions** | Builds and publishes releases for all three OSes |
| **node:test** | Built-in Node test runner, no extra dependency |

## What I learned building it

- **Electron's process model**: the main process holds the privileged work, and the renderer pages stay sandboxed. They only talk through IPC and a `preload` script with `contextBridge`.
- **Security basics for desktop apps**: `contextIsolation`, `sandbox`, a Content-Security-Policy, never sending the API key to the UI, encrypting secrets at rest.
- **Prompting for structured output**: JSON mode, a strict schema in the system prompt, **validating every item** (4 distinct options, valid answer index) and dropping bad ones.
- **Working around LLM limits**: generating in small batches ("lazy buffer") instead of 60 questions at once, and passing already-asked questions to avoid repeats.
- **Scheduling that survives sleep**: a 1-minute tick that compares timestamps works better than one long `setTimeout`, and it keeps working after restarts.
- **Persisting state safely**: write to a temp file, then rename (atomic), so a crash never corrupts data.
- **Native notifications** (the Windows `AppUserModelId`, keeping references so click handlers work) and tray apps.
- **Testing without the network**: faking the `electron` module and `fetch` to test the whole engine.
- **Packaging and releasing**: electron-builder targets, GitHub Actions matrix builds, auto-updates.

## Install and run locally

**Requirements:** [Node.js](https://nodejs.org) 20 or newer (22 recommended), Git, and a free Groq API key from <https://console.groq.com/keys>.

```bash
git clone https://github.com/ysnbs/MindPing.git
cd MindPing
npm install
npm start
```

1. The MindPing window opens. Paste your **Groq API key** and a **model name** (for example `llama-3.3-70b-versatile`; see the [model list](https://console.groq.com/docs/models)). Click **Test connection**, then **Save**.
2. Type a topic and click **Start learning**. The first question arrives as a notification right away.
3. Close the window: MindPing keeps running in the tray (bottom-right on Windows, menu bar on macOS).

**Development mode**: questions come every **1 minute**, whatever delay is set:

```bash
npm run dev
```

**Run the tests:**

```bash
npm test
```

## Build an installer

```bash
npm run dist        # Windows installer → dist/MindPing Setup 1.0.0.exe
npm run dist:all    # Windows + macOS + Linux (macOS builds need a Mac)
```

### Publish a release

Bump `version` in `package.json`, then push a tag:

```bash
git tag v1.0.0
git push origin v1.0.0
```

GitHub Actions builds the installers for the three systems and attaches them to a **GitHub Release**. Installed apps update themselves from these releases.

> The builds are not code-signed, so Windows SmartScreen and macOS Gatekeeper will show a warning the first time. Choose "More info → Run anyway" on Windows, or right-click → Open on macOS.

## Privacy

- No server and no account. MindPing talks **only** to the Groq API, using your key.
- Your key is encrypted with your operating system's keychain and never leaves your computer except to call Groq.
- Your progress is stored locally in `mindping-state.json` in the app's data folder (`%APPDATA%/MindPing` on Windows).

## License

[MIT](LICENSE)

'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  desktopCapturer,
  ipcMain,
  powerSaveBlocker,
  safeStorage,
  session,
  shell,
  systemPreferences
} = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const APP_NAME = 'Class Companion';
app.setName(APP_NAME);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const DEFAULT_SETTINGS = {
  model: 'base',
  language: 'auto',
  summaryEngine: 'builtin',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'qwen2.5:3b',
  geminiModel: 'gemini-2.5-flash'
};
const ALLOWED_MODELS = new Set(['tiny', 'base', 'small', 'medium']);
const ALLOWED_ENGINES = new Set(['builtin', 'ollama', 'gemini']);
const FILE_NAMES = {
  system: 'class-audio.webm',
  mic: 'mic-audio.webm'
};

let mainWindow = null;
let recording = null;
let powerBlockerId = null;
let processing = null;
let allowingClose = false;
let quitting = false;
let settingsCache = null;

function projectRoot() {
  return __dirname;
}

function classNotesRoot() {
  return path.join(app.getPath('documents'), 'Class Notes');
}

function log(...args) {
  console.log('[class-companion]', ...args);
}

function isInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function cleanTitle(value) {
  let title = String(value || '').replace(/\s+/g, ' ').trim();
  title = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/g, '');
  if (!title) title = 'Zoom Class';
  return title.slice(0, 80);
}

function directoryTitle(title) {
  return title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 60) || 'Zoom Class';
}

function stampForFolder(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

async function makeUniqueDir(parent, name) {
  let candidate = path.join(parent, name);
  let counter = 2;
  while (fsSync.existsSync(candidate)) {
    candidate = path.join(parent, `${name} (${counter})`);
    counter += 1;
  }
  return candidate;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

function sealSecret(value) {
  if (!value) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return `enc:${safeStorage.encryptString(value).toString('base64')}`;
    }
  } catch (error) {
    log('Could not encrypt the API key with the operating system key store.', error.message);
  }
  return `plain:${Buffer.from(value, 'utf8').toString('base64')}`;
}

function unsealSecret(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    if (value.startsWith('enc:')) {
      return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    }
    if (value.startsWith('plain:')) {
      return Buffer.from(value.slice(5), 'base64').toString('utf8');
    }
  } catch (error) {
    log('Could not read the saved API key. Enter it again in Settings.', error.message);
  }
  return '';
}

async function loadSettings() {
  if (settingsCache) return settingsCache;
  const file = path.join(app.getPath('userData'), 'settings.json');
  let stored = {};
  try {
    stored = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    stored = {};
  }
  const merged = { ...DEFAULT_SETTINGS };
  if (ALLOWED_MODELS.has(stored.model)) merged.model = stored.model;
  if (ALLOWED_ENGINES.has(stored.summaryEngine)) merged.summaryEngine = stored.summaryEngine;
  if (typeof stored.language === 'string' && stored.language.trim()) merged.language = stored.language.trim().slice(0, 16);
  if (typeof stored.ollamaUrl === 'string' && /^https?:\/\//i.test(stored.ollamaUrl.trim())) merged.ollamaUrl = stored.ollamaUrl.trim().slice(0, 200);
  if (typeof stored.ollamaModel === 'string' && stored.ollamaModel.trim()) merged.ollamaModel = stored.ollamaModel.trim().slice(0, 80);
  if (typeof stored.geminiModel === 'string' && /^[A-Za-z0-9._-]+$/.test(stored.geminiModel.trim())) merged.geminiModel = stored.geminiModel.trim().slice(0, 80);
  merged.geminiKey = unsealSecret(stored.geminiKeySealed);
  settingsCache = merged;
  return merged;
}

function publicSettings(settings) {
  return {
    model: settings.model,
    language: settings.language,
    summaryEngine: settings.summaryEngine,
    ollamaUrl: settings.ollamaUrl,
    ollamaModel: settings.ollamaModel,
    geminiModel: settings.geminiModel,
    hasGeminiKey: Boolean(settings.geminiKey)
  };
}

async function persistSettings(settings) {
  const file = path.join(app.getPath('userData'), 'settings.json');
  const data = {
    model: settings.model,
    language: settings.language,
    summaryEngine: settings.summaryEngine,
    ollamaUrl: settings.ollamaUrl,
    ollamaModel: settings.ollamaModel,
    geminiModel: settings.geminiModel,
    geminiKeySealed: settings.geminiKey ? sealSecret(settings.geminiKey) : ''
  };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2), 'utf8');
}

/* -------------------------------------------------------------------------- */
/* Audio capture permissions                                                  */
/* -------------------------------------------------------------------------- */

function isAppPage(pageUrl) {
  return typeof pageUrl === 'string' && pageUrl.startsWith('file://');
}

function attachMediaHandlers() {
  const appSession = session.defaultSession;

  appSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission !== 'media' && permission !== 'display-capture') return false;
    const pageUrl = webContents ? webContents.getURL() : requestingOrigin;
    return isAppPage(pageUrl);
  });

  appSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = (permission === 'media' || permission === 'display-capture') && isAppPage(webContents.getURL());
    callback(allowed);
  });

  // Electron grants system-audio loopback here. The renderer asks for display
  // media only to trigger this handler, then keeps the audio track and mutes
  // the video track. On Linux Wayland, using the requesting page as the video
  // source avoids the desktop portal picker and still gives loopback audio.
  appSession.setDisplayMediaRequestHandler(async (request, callback) => {
    let answered = false;
    const reply = (value) => {
      if (answered) return;
      answered = true;
      try {
        callback(value);
      } catch (error) {
        log('Display media callback was already closed.', error.message);
      }
    };

    try {
      if (!request.audioRequested) {
        reply(null);
        return;
      }

      let videoSource = null;
      if (process.platform === 'linux' && request.frame) {
        videoSource = request.frame;
      } else {
        const sources = await Promise.race([
          desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }),
          new Promise((resolve) => setTimeout(() => resolve(null), 8000))
        ]);
        if (Array.isArray(sources) && sources.length > 0) {
          videoSource = sources[0];
        }
        if (!videoSource && request.frame) videoSource = request.frame;
      }

      if (!videoSource) {
        reply(null);
        return;
      }
      reply({ video: videoSource, audio: 'loopback' });
    } catch (error) {
      log('Could not answer the system-audio request.', error.message);
      if (!answered && request.frame) {
        try {
          reply({ video: request.frame, audio: 'loopback' });
          return;
        } catch {
          // Fall through to denial.
        }
      }
      reply(null);
    }
  }, { useSystemPicker: false });
}

/* -------------------------------------------------------------------------- */
/* Window                                                                     */
/* -------------------------------------------------------------------------- */

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 820,
    minWidth: 820,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f5f1e8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  // Do not let an accidental key press reload or close the page while a class
  // is recording. The recording runs in this page, so a reload would lose it.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const key = String(input.key || '').toLowerCase();
    const modifier = input.control || input.meta;
    const reload = key === 'f5' || (modifier && key === 'r');
    const devtools = key === 'f12' || (modifier && input.shift && key === 'i');
    if (reload || devtools) event.preventDefault();
  });

  mainWindow.on('close', async (event) => {
    if (allowingClose) return;
    if (recording) {
      event.preventDefault();
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Recording is still running',
        message: 'Stop the recording first.',
        detail: 'Press "Stop and make summary" so the last part of the class audio is saved. Then you can close the window.',
        buttons: ['OK']
      });
      return;
    }
    if (processing) {
      event.preventDefault();
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'A summary is being made',
        message: 'Close the window and stop making the summary?',
        detail: 'The recorded audio is safe. You can make the summary later from the saved audio.',
        buttons: ['Keep working', 'Stop and close'],
        defaultId: 0,
        cancelId: 0
      });
      if (answer.response === 1) {
        cancelProcessing();
        allowingClose = true;
        mainWindow.close();
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/* -------------------------------------------------------------------------- */
/* Recording                                                                  */
/* -------------------------------------------------------------------------- */

function stopPowerBlocker() {
  if (powerBlockerId !== null) {
    try {
      powerSaveBlocker.stop(powerBlockerId);
    } catch {
      // Already stopped.
    }
    powerBlockerId = null;
  }
}

ipcMain.handle('recording:start', async (_event, payload) => {
  if (recording) throw new Error('A recording is already running.');
  if (processing) throw new Error('Wait for the current summary to finish first.');

  const files = Array.isArray(payload && payload.files)
    ? [...new Set(payload.files.filter((key) => key === 'system' || key === 'mic'))]
    : [];
  if (files.length === 0) throw new Error('No audio source is selected.');

  const title = cleanTitle(payload && payload.title);
  const startedAt = new Date();
  const baseDir = classNotesRoot();
  await fs.mkdir(baseDir, { recursive: true });
  const dir = await makeUniqueDir(baseDir, `${stampForFolder(startedAt)} - ${directoryTitle(title)}`);
  await fs.mkdir(dir, { recursive: true });

  const handles = {};
  const writeChains = new Map();
  const bytes = {};
  try {
    for (const fileKey of files) {
      handles[fileKey] = await fs.open(path.join(dir, FILE_NAMES[fileKey]), 'w');
      writeChains.set(fileKey, Promise.resolve());
      bytes[fileKey] = 0;
    }
  } catch (error) {
    await Promise.all(Object.values(handles).map((handle) => handle.close().catch(() => {})));
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  recording = {
    id: crypto.randomUUID(),
    dir,
    handles,
    files,
    writeChains,
    bytes,
    writeError: null,
    startedAt,
    title
  };
  powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');

  return {
    id: recording.id,
    dir,
    title,
    files,
    startedAt: startedAt.toISOString()
  };
});

ipcMain.handle('recording:append', async (_event, payload) => {
  if (!recording || !payload || recording.id !== payload.sessionId) {
    throw new Error('The recording session is no longer active.');
  }
  const fileKey = payload.fileKey;
  const handle = recording.handles[fileKey];
  if (!handle) throw new Error('Unknown recording file.');

  // The renderer sends base64 text so it passes safely through the isolated
  // preload bridge. Audio is only 8 KB/s, so this costs almost nothing.
  const chunk = typeof payload.chunk === 'string'
    ? Buffer.from(payload.chunk, 'base64')
    : Buffer.from(payload.chunk || []);
  if (chunk.length === 0) return { bytes: recording.bytes[fileKey] };

  const previous = recording.writeChains.get(fileKey) || Promise.resolve();
  const current = previous.then(async () => {
    await handle.write(chunk);
    recording.bytes[fileKey] += chunk.length;
  });
  current.catch((error) => {
    recording.writeError = error;
  });
  recording.writeChains.set(fileKey, current.catch(() => {}));

  await current;
  return { bytes: recording.bytes[fileKey] };
});

ipcMain.handle('recording:stop', async (_event, payload) => {
  if (!recording || !payload || recording.id !== payload.sessionId) {
    throw new Error('The recording session is no longer active.');
  }
  const current = recording;
  current.stopping = true;

  await Promise.all([...current.writeChains.values()].map((chain) => chain.catch(() => {})));
  await Promise.all(Object.values(current.handles).map((handle) => handle.close().catch(() => {})));

  recording = null;
  stopPowerBlocker();

  if (current.writeError) {
    throw new Error('The audio could not be saved to disk. Check the free space on your disk and try again.');
  }

  const durationMs = Math.max(0, Math.round(Number(payload.durationMs) || Date.now() - current.startedAt.getTime()));
  const totalBytes = Object.values(current.bytes).reduce((sum, n) => sum + n, 0);
  const meta = {
    title: current.title,
    startedAt: current.startedAt.toISOString(),
    durationMs,
    files: current.files,
    bytes: current.bytes,
    appVersion: app.getVersion()
  };
  await fs.writeFile(path.join(current.dir, 'session.json'), JSON.stringify(meta, null, 2), 'utf8');

  if (totalBytes < 512) {
    throw new Error('The recording was empty. Check that Zoom audio is playing and that the right speaker and microphone are selected.');
  }

  return {
    dir: current.dir,
    title: current.title,
    durationMs,
    bytes: current.bytes,
    files: current.files,
    startedAt: current.startedAt.toISOString()
  };
});

ipcMain.handle('recording:cancel', async (_event, payload) => {
  if (!recording || !payload || recording.id !== payload.sessionId) return { cancelled: false };
  const current = recording;
  recording = null;
  stopPowerBlocker();
  await Promise.all([...current.writeChains.values()].map((chain) => chain.catch(() => {})));
  await Promise.all(Object.values(current.handles).map((handle) => handle.close().catch(() => {})));
  await fs.rm(current.dir, { recursive: true, force: true }).catch(() => {});
  return { cancelled: true };
});

/* -------------------------------------------------------------------------- */
/* Transcription and summary                                                  */
/* -------------------------------------------------------------------------- */

function pythonCommand() {
  const root = projectRoot();
  const venvPython = process.platform === 'win32'
    ? path.join(root, 'python', '.venv', 'Scripts', 'python.exe')
    : path.join(root, 'python', '.venv', 'bin', 'python');

  if (process.env.CLASS_COMPANION_PYTHON && fsSync.existsSync(process.env.CLASS_COMPANION_PYTHON)) {
    return process.env.CLASS_COMPANION_PYTHON;
  }
  if (fsSync.existsSync(venvPython)) return venvPython;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function sendProcessingEvent(data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('processing:event', data);
  }
}

function cancelProcessing() {
  if (!processing) return { cancelled: false };
  processing.cancelled = true;
  try {
    processing.child.kill();
  } catch {
    // Process already ended.
  }
  return { cancelled: true };
}

ipcMain.handle('processing:start', async (_event, payload) => {
  if (processing) throw new Error('A summary is already being made.');
  if (recording) throw new Error('Stop the recording first.');

  const dir = String((payload && payload.dir) || '');
  const audioDurations = payload && payload.audioDurations ? payload.audioDurations : {};
  const files = Array.isArray(payload && payload.files) ? payload.files : [];
  if (!dir || !isInside(classNotesRoot(), dir)) throw new Error('Unknown class folder.');
  if (!files.includes('system') && !files.includes('mic')) throw new Error('No recorded audio was found for this class.');

  const script = path.join(projectRoot(), 'python', 'process_class.py');
  if (!fsSync.existsSync(script)) throw new Error('The processing helper is missing. Run the install script again.');

  const settings = await loadSettings();
  const title = cleanTitle(payload.title);
  const args = [
    script,
    '--out-dir', dir,
    '--title', title,
    '--model', settings.model,
    '--language', settings.language,
    '--summary-engine', settings.summaryEngine,
    '--ollama-url', settings.ollamaUrl,
    '--ollama-model', settings.ollamaModel,
    '--gemini-model', settings.geminiModel,
    '--duration-ms', String(Math.max(0, Math.round(Number(payload.durationMs) || 0))),
    '--started-at', String(payload.startedAt || new Date().toISOString())
  ];

  if (files.includes('system')) {
    args.push('--system-audio', path.join(dir, FILE_NAMES.system));
    args.push('--system-duration-ms', String(Math.round(Number(audioDurations.system) || Number(payload.durationMs) || 0)));
  }
  if (files.includes('mic')) {
    args.push('--mic-audio', path.join(dir, FILE_NAMES.mic));
    args.push('--mic-duration-ms', String(Math.round(Number(audioDurations.mic) || Number(payload.durationMs) || 0)));
  }

  const env = {
    ...process.env,
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    CLASS_COMPANION_MODELS: process.env.CLASS_COMPANION_MODELS || path.join(projectRoot(), 'python', 'models')
  };
  if (settings.summaryEngine === 'gemini' && settings.geminiKey) {
    env.GEMINI_API_KEY = settings.geminiKey;
  } else {
    delete env.GEMINI_API_KEY;
  }

  let child;
  try {
    child = spawn(pythonCommand(), args, {
      cwd: path.join(projectRoot(), 'python'),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    throw new Error(`Could not start the local speech helper (${error.message}). Run the install script again.`);
  }

  processing = {
    child,
    dir,
    cancelled: false,
    gotDone: false,
    gotError: false,
    stdoutBuffer: '',
    stderrTail: ''
  };
  const active = processing;

  const logStream = fsSync.createWriteStream(path.join(dir, 'processing.log'), { flags: 'a' });
  logStream.write(`\n--- Processing started ${new Date().toISOString()} ---\n`);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text) => {
    active.stdoutBuffer += text;
    let newline = active.stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = active.stdoutBuffer.slice(0, newline).trim();
      active.stdoutBuffer = active.stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          const message = JSON.parse(line);
          if (message.type === 'done') active.gotDone = true;
          if (message.type === 'error') active.gotError = true;
          sendProcessingEvent(message);
        } catch {
          logStream.write(`${line}\n`);
        }
      }
      newline = active.stdoutBuffer.indexOf('\n');
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    logStream.write(text);
    active.stderrTail = (active.stderrTail + text).slice(-3000);
  });

  child.on('error', (error) => {
    logStream.write(`Spawn error: ${error.message}\n`);
    active.gotError = true;
    if (processing === active) processing = null;
    if (!active.cancelled) {
      sendProcessingEvent({
        type: 'error',
        message: `Could not start the local speech helper. Run the install script again. (${error.message})`
      });
    }
  });

  child.on('close', (code) => {
    logStream.write(`--- Processing ended with code ${code} ---\n`);
    logStream.end();
    if (active.stdoutBuffer.trim()) {
      logStream.write(`${active.stdoutBuffer.trim()}\n`);
    }
    const wasCancelled = active.cancelled;
    if (processing === active) processing = null;

    if (wasCancelled) {
      sendProcessingEvent({ type: 'cancelled', message: 'Summary cancelled. The recorded audio is still saved.' });
      return;
    }
    if (code === 0 && active.gotDone) return;
    if (active.gotError) return;

    let detail = active.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
    if (/No module named|ModuleNotFoundError/i.test(detail)) {
      detail = 'A speech helper component is missing. Run the install script again.';
    }
    sendProcessingEvent({
      type: 'error',
      message: detail
        ? `The local speech helper stopped with an error: ${detail}`
        : 'The local speech helper stopped before it finished. Check that the install script completed and that you have free disk space.'
    });
  });

  return { started: true };
});

ipcMain.handle('processing:cancel', async () => cancelProcessing());

ipcMain.handle('classes:read-summary', async (_event, dir) => {
  const folder = String(dir || '');
  if (!isInside(classNotesRoot(), folder)) throw new Error('Unknown class folder.');
  const text = await fs.readFile(path.join(folder, 'summary.txt'), 'utf8');
  return { text: text.slice(0, 300000) };
});

/* -------------------------------------------------------------------------- */
/* App info, external links, files                                            */
/* -------------------------------------------------------------------------- */

const ALLOWED_URLS = new Set([
  'https://aistudio.google.com/app/apikey',
  'https://ollama.com/download',
  'https://ollama.com/library'
]);

ipcMain.handle('app:bootstrap', async () => {
  const settings = await loadSettings();
  const python = pythonCommand();
  const readyCandidates = [
    process.env.CLASS_COMPANION_PYTHON,
    process.platform === 'win32'
      ? path.join(projectRoot(), 'python', '.venv', 'Scripts', 'python.exe')
      : path.join(projectRoot(), 'python', '.venv', 'bin', 'python')
  ].filter(Boolean);
  const pythonReady = readyCandidates.some((candidate) => fsSync.existsSync(candidate));
  return {
    appName: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    sessionType: process.env.XDG_SESSION_TYPE || '',
    settings: publicSettings(settings),
    classNotesDir: classNotesRoot(),
    pythonReady,
    pythonPath: python,
    arch: process.arch,
    permissions: {
      screen: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'not-needed',
      microphone: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('microphone') : 'not-needed'
    }
  };
});

ipcMain.handle('settings:save', async (_event, incoming) => {
  const current = await loadSettings();
  const next = { ...current };
  if (incoming && ALLOWED_MODELS.has(incoming.model)) next.model = incoming.model;
  if (incoming && ALLOWED_ENGINES.has(incoming.summaryEngine)) next.summaryEngine = incoming.summaryEngine;
  if (incoming && typeof incoming.language === 'string') {
    const language = incoming.language.trim().toLowerCase().slice(0, 16);
    next.language = language || 'auto';
  }
  if (incoming && typeof incoming.ollamaUrl === 'string' && /^https?:\/\/[^\s]+$/i.test(incoming.ollamaUrl.trim())) {
    next.ollamaUrl = incoming.ollamaUrl.trim().replace(/\/+$/, '').slice(0, 200);
  }
  if (incoming && typeof incoming.ollamaModel === 'string' && incoming.ollamaModel.trim()) {
    next.ollamaModel = incoming.ollamaModel.trim().slice(0, 80);
  }
  if (incoming && typeof incoming.geminiModel === 'string' && /^[A-Za-z0-9._-]+$/.test(incoming.geminiModel.trim())) {
    next.geminiModel = incoming.geminiModel.trim().slice(0, 80);
  }
  if (incoming && incoming.clearGeminiKey === true) next.geminiKey = '';
  if (incoming && typeof incoming.geminiKey === 'string' && incoming.geminiKey.trim()) {
    next.geminiKey = incoming.geminiKey.trim();
  }
  await persistSettings(next);
  settingsCache = next;
  return publicSettings(next);
});

ipcMain.handle('app:open-path', async (_event, targetPath) => {
  const target = String(targetPath || '');
  if (!isInside(classNotesRoot(), target)) throw new Error('This app can only open files inside the Class Notes folder.');
  const errorMessage = await shell.openPath(target);
  if (errorMessage) throw new Error(errorMessage);
  return { opened: true };
});

ipcMain.handle('app:open-url', async (_event, url) => {
  if (!ALLOWED_URLS.has(String(url))) throw new Error('This link is not allowed.');
  await shell.openExternal(String(url));
  return { opened: true };
});

ipcMain.handle('app:restart', async () => {
  if (recording || processing) return { restarted: false };
  allowingClose = true;
  app.relaunch();
  app.exit(0);
  return { restarted: true };
});

/* -------------------------------------------------------------------------- */
/* App lifecycle                                                              */
/* -------------------------------------------------------------------------- */

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  attachMediaHandlers();
  createWindow();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (quitting) return;
  if (recording) {
    event.preventDefault();
    return;
  }
  if (processing) {
    event.preventDefault();
    cancelProcessing();
    quitAfterCancel();
    return;
  }
  stopPowerBlocker();
});

let quitTimer = null;
function quitAfterCancel() {
  if (quitting) return;
  quitting = true;
  clearTimeout(quitTimer);
  quitTimer = setTimeout(() => app.quit(), 700);
}

app.on('will-quit', () => {
  stopPowerBlocker();
});

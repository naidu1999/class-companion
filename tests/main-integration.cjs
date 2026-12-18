'use strict';

/*
 * Optional integration test for main.js with a mocked Electron runtime and the
 * real Python helper. It records through the IPC handlers, runs Whisper (Base
 * model) on a short WebM/Opus clip, and checks the files that come back.
 *
 * Usage (needs internet the first time for the Base model, or a cache):
 *   node tests/main-integration.cjs
 *
 * The model cache can be changed with CLASS_COMPANION_MODELS and the clip with
 * CLASS_COMPANION_TEST_CLIP. The included clip is a public-domain speech sample
 * from the whisper.cpp project.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const projectRoot = path.resolve(__dirname, '..');
const testClip = process.env.CLASS_COMPANION_TEST_CLIP || path.join(__dirname, 'fixtures', 'jfk.webm');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-main-'));
const userData = path.join(tmpRoot, 'userData');
const documents = path.join(tmpRoot, 'Documents');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(documents, { recursive: true });

const handlers = new Map();
const sentEvents = [];
const openedPaths = [];
const openedUrls = [];
let readyCallback = null;
let displayHandler = null;
let permissionCheck = null;
let permissionRequest = null;
let powerStarts = 0;
let powerStops = 0;

class MockWebContents {
  setWindowOpenHandler() {}
  on() {}
  send(channel, data) { sentEvents.push({ channel, data }); }
  getURL() { return 'file:///app/renderer/index.html'; }
}

class MockBrowserWindow {
  constructor() {
    this.webContents = new MockWebContents();
    this.events = {};
  }
  static getAllWindows() { return []; }
  once(event, callback) { if (event === 'ready-to-show') readyCallback = callback; }
  loadFile() {}
  on(event, callback) { this.events[event] = callback; }
  show() {}
  focus() {}
  restore() {}
  isMinimized() { return false; }
  isDestroyed() { return false; }
  close() {}
}

const app = {
  name: '',
  setName(name) { this.name = name; },
  requestSingleInstanceLock: () => true,
  getPath(name) { return name === 'userData' ? userData : documents; },
  getVersion: () => '1.0.0',
  whenReady: () => Promise.resolve(),
  on() {},
  quit() {},
  relaunch() {},
  exit() {}
};

const electronMock = {
  app,
  BrowserWindow: MockBrowserWindow,
  Menu: { setApplicationMenu() {} },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  desktopCapturer: { getSources: async () => [{ id: 'screen:0:0', name: 'Entire Screen' }] },
  ipcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
  powerSaveBlocker: {
    start() { powerStarts += 1; return powerStarts; },
    stop() { powerStops += 1; }
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => ''
  },
  session: {
    defaultSession: {
      setPermissionCheckHandler(handler) { permissionCheck = handler; },
      setPermissionRequestHandler(handler) { permissionRequest = handler; },
      setDisplayMediaRequestHandler(handler) { displayHandler = handler; }
    }
  },
  shell: {
    openPath: async (target) => { openedPaths.push(target); return ''; },
    openExternal: async (url) => { openedUrls.push(url); }
  },
  systemPreferences: { getMediaAccessStatus: () => 'not-needed' }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};

const waitFor = async (predicate, timeoutMs = 240000, label = 'condition') => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}. Recent events: ${JSON.stringify(sentEvents.slice(-6))}`);
};

(async () => {
  if (!fs.existsSync(testClip)) {
    throw new Error(`The test clip was not found: ${testClip}`);
  }

  require(path.join(projectRoot, 'main.js'));
  await waitFor(() => readyCallback && displayHandler && permissionCheck && permissionRequest, 3000, 'main init');
  readyCallback();
  const invoke = async (channel, payload) => handlers.get(channel)({}, payload);

  // Permission and loopback handlers.
  assert.equal(permissionCheck({ getURL: () => 'file:///app/renderer/index.html' }, 'media', 'file://'), true);
  assert.equal(permissionCheck({ getURL: () => 'https://evil.example' }, 'media', 'https://evil.example'), false);
  let permissionAnswer = null;
  permissionRequest({ getURL: () => 'file:///app/renderer/index.html' }, 'display-capture', (allowed) => { permissionAnswer = allowed; });
  assert.equal(permissionAnswer, true);
  const frame = { id: 'frame' };
  const displayAnswer = await new Promise((resolve) => displayHandler({ audioRequested: true, frame, videoRequested: true }, resolve));
  assert.equal(displayAnswer.audio, 'loopback');
  if (process.platform === 'linux') {
    assert.equal(displayAnswer.video, frame, 'Linux should use the requesting frame for video to avoid the portal');
  }

  // Bootstrap and settings.
  const boot = await invoke('app:bootstrap');
  assert.equal(boot.pythonReady, true, 'python venv should be detected');
  assert.ok(boot.classNotesDir.endsWith(path.join('Documents', 'Class Notes')));
  assert.equal(boot.settings.summaryEngine, 'builtin');
  assert.equal(boot.settings.hasGeminiKey, false);
  const saved = await invoke('settings:save', {
    model: 'base',
    summaryEngine: 'builtin',
    language: 'en',
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'qwen2.5:3b',
    geminiModel: 'gemini-2.5-flash',
    geminiKey: 'secret-test-key'
  });
  assert.equal(saved.model, 'base');
  assert.equal(saved.language, 'en');
  assert.equal(saved.hasGeminiKey, true);
  assert.equal('geminiKey' in saved, false, 'key must not be returned to the renderer');
  const settingsRaw = await fsp.readFile(path.join(userData, 'settings.json'), 'utf8');
  assert.equal(settingsRaw.includes('secret-test-key'), false, 'key must not be stored as plain text in settings.json');
  const boot2 = await invoke('app:bootstrap');
  assert.equal(boot2.settings.hasGeminiKey, true);

  // External links are limited.
  const aiStudioUrl = 'https://aistudio.google.com/app/apikey';
  await invoke('app:open-url', aiStudioUrl);
  assert.deepEqual(openedUrls, [aiStudioUrl]);
  await assert.rejects(() => invoke('app:open-url', 'https://evil.example'), /not allowed/);

  // Recording: chunked base64 append into two files, then stop.
  const rec = await invoke('recording:start', { title: 'Biology 101: Cells?', files: ['system', 'mic'] });
  assert.ok(rec.dir.startsWith(path.join(documents, 'Class Notes')));
  assert.ok(path.basename(rec.dir).endsWith(' - Biology 101 Cells'));
  // Real MediaRecorder chunks are kilobytes long. Use over 512 bytes so the
  // main process's "empty recording" guard is exercised the same way.
  const sysChunk1 = Buffer.alloc(1024, 0x11);
  const sysChunk2 = Buffer.alloc(800, 0x22);
  const micChunk = Buffer.alloc(900, 0x33);
  await Promise.all([
    invoke('recording:append', { sessionId: rec.id, fileKey: 'system', chunk: sysChunk1.toString('base64') }),
    invoke('recording:append', { sessionId: rec.id, fileKey: 'mic', chunk: micChunk.toString('base64') }),
    invoke('recording:append', { sessionId: rec.id, fileKey: 'system', chunk: sysChunk2.toString('base64') })
  ]);
  const stopInfo = await invoke('recording:stop', { sessionId: rec.id, durationMs: 11000 });
  assert.equal(stopInfo.files.length, 2);
  assert.equal(stopInfo.bytes.system, sysChunk1.length + sysChunk2.length);
  assert.equal(stopInfo.bytes.mic, micChunk.length);
  const writtenSystem = await fsp.readFile(path.join(rec.dir, 'class-audio.webm'));
  assert.deepEqual(writtenSystem, Buffer.concat([sysChunk1, sysChunk2]));
  assert.deepEqual(await fsp.readFile(path.join(rec.dir, 'mic-audio.webm')), micChunk);
  assert.ok(fs.existsSync(path.join(rec.dir, 'session.json')));
  assert.equal(powerStarts, 1);
  assert.equal(powerStops, 1);
  await assert.rejects(() => invoke('recording:append', { sessionId: rec.id, fileKey: 'system', chunk: '' }), /no longer active/);

  // Real class folder with a WebM/Opus test clip, then main -> Python -> files.
  const classDir = path.join(documents, 'Class Notes', '2026-12-18 09-00 - Integration Test');
  await fsp.mkdir(classDir, { recursive: true });
  await fsp.copyFile(testClip, path.join(classDir, 'class-audio.webm'));

  sentEvents.length = 0;
  const started = await invoke('processing:start', {
    dir: classDir,
    title: 'Integration Test',
    durationMs: 11000,
    startedAt: '2026-12-18T09:00:00.000Z',
    files: ['system'],
    audioDurations: { system: 11000 }
  });
  assert.equal(started.started, true);
  const doneEvent = await waitFor(
    () => sentEvents.find((item) => item.channel === 'processing:event' && item.data.type === 'done'),
    240000,
    'done event'
  );
  assert.equal(doneEvent.data.engine_used, 'builtin');
  assert.ok(doneEvent.data.transcript_segments >= 1);
  assert.equal(sentEvents.some((item) => item.data.type === 'error'), false);
  const transcript = await fsp.readFile(path.join(classDir, 'transcript.txt'), 'utf8');
  assert.match(transcript, /fellow Americans/i);
  const summaryText = await fsp.readFile(path.join(classDir, 'summary.txt'), 'utf8');
  assert.match(summaryText, /CLASS SUMMARY: INTEGRATION TEST/);
  assert.match(summaryText, /KEY POINTS AND DEFINITIONS/);
  const read = await invoke('classes:read-summary', classDir);
  assert.equal(read.text, summaryText);
  assert.ok(fs.existsSync(path.join(classDir, 'summary.md')));
  assert.ok((await fsp.stat(path.join(classDir, 'processing.log'))).size > 0);
  await assert.rejects(() => invoke('classes:read-summary', documents), /Unknown class folder/);
  await assert.rejects(() => invoke('app:open-path', '/etc/passwd'), /Class Notes folder/);
  await invoke('app:open-path', path.join(classDir, 'summary.txt'));
  assert.ok(openedPaths[openedPaths.length - 1].endsWith('summary.txt'));

  console.log('MAIN INTEGRATION PASSED');
  console.log('  class dir:', classDir);
  console.log('  events:', sentEvents.map((item) => item.data.type + (item.data.percent ? ':' + item.data.percent : '')).join(', '));
  console.log('  transcript:', transcript.trim().split('\n').slice(-1)[0]);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  console.error('Recent events:', JSON.stringify(sentEvents.slice(-8), null, 2));
  process.exit(1);
});

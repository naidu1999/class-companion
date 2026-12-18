'use strict';

/*
 * Renderer smoke test with a simulated Electron bridge and fake media devices.
 * It does not capture real audio; it checks the UI state machine, settings,
 * capture error handling, recording chunk upload, and done screen.
 *
 * Run from the project root:
 *   NODE_PATH=/tmp/uitest/node_modules node tests/ui-smoke.cjs
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeStream({ audio = true, video = false, label = '' } = {}) {
  const audioTrack = {
    kind: 'audio',
    enabled: true,
    contentHint: '',
    stopped: false,
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    stop() { this.stopped = true; }
  };
  const videoTrack = {
    kind: 'video',
    enabled: true,
    stopped: false,
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    stop() { this.stopped = true; }
  };
  const stream = {
    label,
    removed: [],
    getAudioTracks: () => (audio ? [audioTrack] : []),
    getVideoTracks: () => (video && !stream.removed.includes(videoTrack) ? [videoTrack] : []),
    getTracks: () => [audioTrack, videoTrack].filter((track) => (track.kind === 'audio' ? audio : video) && !stream.removed.includes(track)),
    removeTrack(track) { stream.removed.push(track); },
    audioTrack,
    videoTrack
  };
  return stream;
}

async function main() {
  const dom = new JSDOM(html, { url: 'file:///app/renderer/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;

  window.scrollTo = () => {};
  window.confirm = () => true;

  let settings = {
    model: 'small',
    language: 'auto',
    summaryEngine: 'builtin',
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'qwen2.5:3b',
    geminiModel: 'gemini-2.5-flash',
    hasGeminiKey: false
  };
  const calls = {
    startRecording: [], appendChunk: [], stopRecording: [], startProcessing: [], openPath: [], openUrl: [], saveSettings: []
  };
  let processingListener = null;
  let processingJob = null;

  const boot = {
    appName: 'Class Companion',
    version: '1.0.0',
    platform: 'win32',
    sessionType: '',
    classNotesDir: 'C:\\Users\\Naidu\\Documents\\Class Notes',
    pythonReady: true,
    permissions: { screen: 'not-needed', microphone: 'not-needed' }
  };

  window.classCompanion = {
    getBootstrap: async () => ({ ...boot, settings: { ...settings } }),
    saveSettings: async (payload) => {
      calls.saveSettings.push(payload);
      settings = { ...settings, ...payload };
      if (payload.clearGeminiKey) settings.hasGeminiKey = false;
      if (payload.geminiKey) settings.hasGeminiKey = true;
      delete settings.geminiKey;
      delete settings.clearGeminiKey;
      return { ...settings };
    },
    startRecording: async (payload) => {
      calls.startRecording.push(payload);
      return {
        id: 'session-1',
        dir: '/docs/Class Notes/2026-12-18 09-00 - Biology 101',
        title: payload.title,
        files: payload.files,
        startedAt: '2026-12-18T09:00:00.000Z'
      };
    },
    appendChunk: async (payload) => {
      calls.appendChunk.push(payload);
      return { bytes: calls.appendChunk.length * 4 };
    },
    stopRecording: async (payload) => {
      calls.stopRecording.push(payload);
      return {
        dir: '/docs/Class Notes/2026-12-18 09-00 - Biology 101',
        title: 'Biology 101',
        files: ['system', 'mic'],
        durationMs: payload.durationMs,
        startedAt: '2026-12-18T09:00:00.000Z'
      };
    },
    cancelRecording: async () => ({ cancelled: true }),
    startProcessing: async (payload) => {
      calls.startProcessing.push(payload);
      processingJob = payload;
      return { started: true };
    },
    cancelProcessing: async () => ({ cancelled: true }),
    onProcessingEvent: (callback) => {
      processingListener = callback;
      return () => {};
    },
    readSummary: async () => ({ text: 'CLASS SUMMARY: BIOLOGY 101\n\nOVERVIEW\nThis class covered cell division.\n' }),
    openPath: async (target) => {
      calls.openPath.push(target);
      return { opened: true };
    },
    openUrl: async (url) => {
      calls.openUrl.push(url);
      return { opened: true };
    },
    restartApp: async () => ({ restarted: true })
  };

  const recorderInstances = [];
  class FakeMediaRecorder {
    constructor(stream, options) {
      this.stream = stream;
      this.options = options;
      this.state = 'inactive';
      this.listeners = {};
      recorderInstances.push(this);
    }
    static isTypeSupported() { return true; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    start(timeslice) {
      this.state = 'recording';
      this.timeslice = timeslice;
    }
    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      const event = { data: { size: 4, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer } };
      for (const listener of this.listeners.dataavailable || []) listener(event);
      for (const listener of this.listeners.stop || []) listener({});
    }
  }

  class FakeAudioContext {
    constructor() { this.state = 'running'; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    addEventListener() {}
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 0,
        smoothingTimeConstant: 0,
        connect() {},
        getFloatTimeDomainData(array) { array.fill(0.01); }
      };
    }
  }

  const systemStream = makeStream({ audio: true, video: true, label: 'system' });
  const micStream = makeStream({ audio: true, video: false, label: 'mic' });
  const mediaDevices = {
    getDisplayMedia: async () => systemStream,
    getUserMedia: async () => micStream
  };
  Object.defineProperty(window.navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
  window.MediaRecorder = FakeMediaRecorder;
  window.AudioContext = FakeAudioContext;

  const $ = (id) => document.getElementById(id);
  const click = (id) => $(id).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  // Run the renderer code in this window. The external script tag is not
  // fetched by jsdom, so evaluate the same file directly.
  window.eval(appJs);
  await wait(40);

  // 1. Home screen starts ready.
  assert.equal($('view-home').classList.contains('hidden'), false, 'home view should show');
  assert.equal($('view-recording').classList.contains('hidden'), true);
  assert.equal($('notesDir').textContent, boot.classNotesDir);
  assert.match($('modeLine').textContent, /Whisper Small/);
  assert.match($('modeLine').textContent, /Built-in offline summary/);
  assert.equal($('startBtn').disabled, false);
  assert.equal($('homeAlert').classList.contains('hidden'), true);

  // 2. Settings: Gemini needs a key, then saves a key, then switches back to built-in.
  click('settingsBtn');
  assert.equal($('settingsModal').classList.contains('hidden'), false);
  $('engineSelect').value = 'gemini';
  $('engineSelect').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('geminiFields').classList.contains('hidden'), false);
  click('saveSettingsBtn');
  await wait(10);
  assert.equal($('settingsError').classList.contains('hidden'), false);
  assert.match($('settingsError').textContent, /Add a Gemini API key/);
  assert.equal($('settingsModal').classList.contains('hidden'), false);
  $('geminiKey').value = 'test-key-abc';
  $('geminiKey').dispatchEvent(new window.Event('input', { bubbles: true }));
  click('saveSettingsBtn');
  await wait(20);
  assert.equal($('settingsModal').classList.contains('hidden'), true, 'settings should close after save');
  assert.equal(calls.saveSettings.length, 1);
  assert.equal(calls.saveSettings[0].geminiKey, 'test-key-abc');
  assert.equal(calls.saveSettings[0].summaryEngine, 'gemini');
  assert.match($('modeLine').textContent, /Gemini \(gemini-2.5-flash\)/);
  assert.doesNotMatch($('modeLine').textContent, /add a free key/);

  click('settingsBtn');
  assert.equal($('geminiKeyHint').textContent.includes('A key is saved'), true);
  assert.equal($('removeKeyBtn').classList.contains('hidden'), false);
  $('engineSelect').value = 'builtin';
  $('engineSelect').dispatchEvent(new window.Event('change', { bubbles: true }));
  click('saveSettingsBtn');
  await wait(20);
  assert.equal(calls.saveSettings.length, 2);
  assert.match($('modeLine').textContent, /Built-in offline summary/);

  // External help links go through the limited API.
  click('settingsBtn');
  $('engineSelect').value = 'gemini';
  $('engineSelect').dispatchEvent(new window.Event('change', { bubbles: true }));
  document.querySelector('.link-btn[data-url="https://aistudio.google.com/app/apikey"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(10);
  assert.deepEqual(calls.openUrl, ['https://aistudio.google.com/app/apikey']);
  click('cancelSettingsBtn');
  assert.equal($('settingsModal').classList.contains('hidden'), true);

  // 3. Permission denied shows a clear error and no session is created.
  mediaDevices.getDisplayMedia = async () => {
    const error = new Error('Permission denied');
    error.name = 'NotAllowedError';
    throw error;
  };
  click('startBtn');
  await wait(20);
  assert.equal(calls.startRecording.length, 0);
  assert.equal($('homeAlert').classList.contains('hidden'), false);
  assert.match($('homeAlert').textContent, /Permission to capture system audio was denied/);
  assert.equal($('view-home').classList.contains('hidden'), false);

  // 4. Successful start records system + mic in separate 10-second chunk streams.
  mediaDevices.getDisplayMedia = async () => systemStream;
  $('titleInput').value = 'Biology 101';
  click('startBtn');
  await wait(40);
  assert.equal(calls.startRecording.length, 1);
  assert.deepEqual(plain(calls.startRecording[0]), { title: 'Biology 101', files: ['system', 'mic'] });
  assert.equal($('view-recording').classList.contains('hidden'), false, 'recording view should show');
  assert.equal($('settingsBtn').disabled, true);
  assert.equal(recorderInstances.length, 2);
  assert.equal(recorderInstances[0].timeslice, 10000);
  assert.equal(recorderInstances[0].state, 'recording');
  assert.equal(systemStream.videoTrack.stopped, true, 'video track should be stopped');
  assert.equal(systemStream.removed.includes(systemStream.videoTrack), true, 'video track should be removed from the stream');
  assert.equal(systemStream.getVideoTracks().length, 0, 'recorder stream should contain audio only');
  assert.equal(systemStream.audioTrack.stopped, false);
  assert.equal($('systemMeterRow').classList.contains('hidden'), false);
  assert.equal($('micMeterRow').classList.contains('hidden'), false);
  await wait(180);
  assert.match($('systemMeterState').textContent, /Sound detected/);

  // 5. Stop flushes every final chunk before asking the main process to close files.
  click('stopBtn');
  await wait(80);
  assert.equal(recorderInstances.every((recorder) => recorder.state === 'inactive'), true);
  assert.equal(calls.appendChunk.length >= 2, true, 'both final chunks should be uploaded');
  assert.equal(calls.appendChunk.every((call) => typeof call.chunk === 'string'), true);
  assert.equal(Buffer.from(calls.appendChunk[0].chunk, 'base64').length, 4);
  assert.equal(calls.stopRecording.length, 1);
  assert.equal(calls.stopRecording[0].sessionId, 'session-1');
  assert.equal(systemStream.audioTrack.stopped, true);
  assert.equal(micStream.audioTrack.stopped, true);
  assert.equal($('view-processing').classList.contains('hidden'), false);
  assert.equal(calls.startProcessing.length, 1);
  assert.equal(calls.startProcessing[0].title, 'Biology 101');
  assert.deepEqual(plain(calls.startProcessing[0].files), ['system', 'mic']);
  assert.equal(typeof calls.startProcessing[0].durationMs, 'number');

  // 6. Progress, fallback warning, and done screen.
  processingListener({ type: 'progress', stage: 'transcribe', percent: 42, message: 'Transcribing the Zoom / class audio (part 1 of 5)…' });
  assert.equal($('progressBar').style.width, '42%');
  assert.match($('procMessage').textContent, /part 1 of 5/);
  processingListener({ type: 'warning', message: 'Ollama was not available, so the built-in summary was used.' });
  assert.equal($('procWarning').classList.contains('hidden'), false);
  processingListener({
    type: 'done',
    dir: '/docs/Class Notes/2026-12-18 09-00 - Biology 101',
    title: 'Biology 101',
    duration_label: '10 min 35 sec',
    engine_label: 'Built-in local summarizer (offline, no AI model)',
    elapsed_seconds: 12,
    warnings: ['Ollama was not available, so the built-in summary was used.'],
    summary_txt: '/docs/Class Notes/2026-12-18 09-00 - Biology 101/summary.txt',
    summary_md: '/docs/Class Notes/2026-12-18 09-00 - Biology 101/summary.md',
    transcript_txt: '/docs/Class Notes/2026-12-18 09-00 - Biology 101/transcript.txt',
    summary_dir: '/docs/Class Notes/2026-12-18 09-00 - Biology 101'
  });
  await wait(30);
  assert.equal($('view-done').classList.contains('hidden'), false, 'done view should show');
  assert.equal($('doneTitle').textContent, 'Biology 101');
  assert.match($('doneMeta').textContent, /10 min 35 sec/);
  assert.match($('doneMeta').textContent, /Built-in local summarizer/);
  assert.equal($('doneWarning').classList.contains('hidden'), false);
  assert.match($('summaryPreview').textContent, /CLASS SUMMARY: BIOLOGY 101/);
  assert.equal($('settingsBtn').disabled, false);

  click('openTxtBtn');
  await wait(10);
  click('openMdBtn');
  click('openTranscriptBtn');
  click('openFolderBtn');
  await wait(20);
  assert.deepEqual(calls.openPath, [
    '/docs/Class Notes/2026-12-18 09-00 - Biology 101/summary.txt',
    '/docs/Class Notes/2026-12-18 09-00 - Biology 101/summary.md',
    '/docs/Class Notes/2026-12-18 09-00 - Biology 101/transcript.txt',
    '/docs/Class Notes/2026-12-18 09-00 - Biology 101'
  ]);

  click('newClassBtn');
  await wait(10);
  assert.equal($('view-home').classList.contains('hidden'), false);
  assert.equal($('titleInput').value, '');
  assert.equal($('startBtn').disabled, false);

  // 7. Processing error screen keeps the job and can try again.
  mediaDevices.getDisplayMedia = async () => systemStream;
  $('titleInput').value = 'Retry Test';
  click('startBtn');
  await wait(40);
  click('stopBtn');
  await wait(80);
  assert.equal(calls.startProcessing.length, 2);
  processingListener({ type: 'error', message: 'No speech was found in the recording.' });
  await wait(10);
  assert.equal($('view-error').classList.contains('hidden'), false);
  assert.match($('errorMessage').textContent, /No speech was found/);
  assert.equal($('retryBtn').classList.contains('hidden'), false);
  click('retryBtn');
  await wait(20);
  assert.equal(calls.startProcessing.length, 3, 'retry should start the same job again');
  assert.equal($('view-processing').classList.contains('hidden'), false);
  processingListener({ type: 'cancelled', message: 'cancelled' });
  await wait(10);
  assert.equal($('view-home').classList.contains('hidden'), false);
  assert.match($('homeAlert').textContent, /Summary cancelled/);

  // 8. A missing speech helper blocks the start button with a clear message.
  window.close();
  const dom2 = new JSDOM(html, { url: 'file:///app/renderer/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  dom2.window.scrollTo = () => {};
  let listener2 = null;
  dom2.window.classCompanion = {
    getBootstrap: async () => ({ ...boot, pythonReady: false, settings: { ...settings, summaryEngine: 'builtin' } }),
    onProcessingEvent: (cb) => { listener2 = cb; return () => {}; }
  };
  dom2.window.eval(appJs);
  await wait(40);
  assert.equal(dom2.window.document.getElementById('startBtn').disabled, true);
  assert.match(dom2.window.document.getElementById('homeAlert').textContent, /speech helper is not set up/);
  dom2.window.close();

  console.log('UI smoke test passed: home, settings, permission error, recording, stop/flush, processing, done, retry, missing helper.');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

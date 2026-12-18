'use strict';

(() => {
  const api = window.classCompanion;
  const $ = (id) => document.getElementById(id);
  const VIEWS = ['home', 'recording', 'processing', 'done', 'error'];
  const MODEL_LABELS = { tiny: 'Tiny (fastest)', base: 'Base (fast)', small: 'Small (balanced)', medium: 'Medium (best accuracy)' };
  const MODEL_HELP = {
    tiny: 'Tiny is the fastest option and downloads about 75 MB once. Use it when speed matters most. Accuracy is lower than Base, so check the transcript for names and numbers.',
    base: 'Base is the default. It is fast and downloads about 150 MB once. A 3-hour class takes about 10–25 minutes to transcribe on a typical laptop CPU.',
    small: 'Small gives better accuracy for clear class audio. It downloads about 500 MB once on the first class and is then stored on this computer. A 3-hour class can take 25–60 minutes to transcribe on a typical laptop CPU.',
    medium: 'Medium is more accurate but slower and downloads about 1.5 GB once. A 3-hour class can take 1–2 hours or more on a laptop CPU.'
  };

  const state = {
    bootstrap: null,
    settings: null,
    view: 'home',
    startBusy: false,
    recording: null,
    stopping: false,
    media: { audioContext: null, meterTimer: null, meterDefs: [] },
    timerId: null,
    elapsedMs: 0,
    procTimer: null,
    procStart: 0,
    processingJob: null,
    lastJob: null,
    done: null,
    settingsHasSavedKey: false,
    clearGeminiKey: false,
    toastTimer: null
  };

  /* ------------------------------------------------------------------------ */
  /* Small helpers                                                            */
  /* ------------------------------------------------------------------------ */

  function friendlyError(error) {
    return String((error && error.message) || error || 'Unknown error')
      .replace(/^Error invoking remote method '[^']+':\s*/i, '')
      .replace(/^Error:\s*/i, '')
      .trim();
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
  }

  function formatElapsed(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours) return `${hours} hr ${minutes} min`;
    if (minutes) return `${minutes} min ${secs} sec`;
    return `${secs} sec`;
  }

  function formatMegabytes(bytes) {
    if (!bytes) return '0 MB';
    const mb = bytes / (1024 * 1024);
    return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  function showView(name) {
    state.view = name;
    for (const view of VIEWS) {
      const element = $(`view-${view}`);
      if (element) element.classList.toggle('hidden', view !== name);
    }
    $('settingsBtn').disabled = name === 'recording' || name === 'processing';
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------------------ */
  /* Home                                                                     */
  /* ------------------------------------------------------------------------ */

  function showHomeAlert(message, type = 'error') {
    const alert = $('homeAlert');
    alert.className = `alert ${type}`;
    alert.textContent = message;
    alert.classList.remove('hidden');
  }

  function hideHomeAlert() {
    const alert = $('homeAlert');
    alert.className = 'alert hidden';
    alert.textContent = '';
  }

  function refreshStartButton() {
    const btn = $('startBtn');
    const ready = Boolean(state.bootstrap && state.bootstrap.pythonReady);
    btn.disabled = Boolean(state.startBusy || !ready || state.recording);
    $('startBtnLabel').textContent = state.startBusy ? 'Opening audio…' : 'Start recording';
  }

  function updateHomeHints() {
    if (!state.settings) return;
    const settings = state.settings;
    const engineText = settings.summaryEngine === 'ollama'
      ? `Ollama local model (${settings.ollamaModel})`
      : settings.summaryEngine === 'gemini'
        ? `Gemini (${settings.geminiModel})${settings.hasGeminiKey ? '' : ' — add a free key in Settings'}`
        : 'Built-in offline summary';
    $('modeLine').textContent = `Whisper ${MODEL_LABELS[settings.model] || settings.model} · ${engineText} · Language: ${settings.language === 'auto' ? 'auto' : settings.language}`;
  }

  function showStartupHints() {
    const boot = state.bootstrap;
    if (!boot) return;
    if (!boot.pythonReady) {
      showHomeAlert('The speech helper is not set up yet. Close the app and run the install script for your computer (see the README), then open the app again.', 'error');
      return;
    }
    if (boot.platform === 'darwin' && boot.permissions && boot.permissions.screen !== 'granted') {
      showHomeAlert('macOS needs Screen & System Audio Recording permission to capture Zoom audio. Open System Settings → Privacy & Security → Screen & System Audio Recording, allow this app, then quit and reopen the app. Also allow the Microphone when asked.', 'info');
      return;
    }
    if (boot.platform === 'linux' && boot.sessionType === 'wayland') {
      showHomeAlert('Linux Wayland detected. If the first recording has no class audio, make sure PipeWire or PulseAudio is running, or turn off "Zoom / system audio" to record from your microphone only.', 'info');
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Capture and recording                                                    */
  /* ------------------------------------------------------------------------ */

  function preferredMimeType() {
    if (!window.MediaRecorder) return '';
    const choices = ['audio/webm;codecs=opus', 'audio/webm'];
    for (const choice of choices) {
      try {
        if (MediaRecorder.isTypeSupported(choice)) return choice;
      } catch {
        // Try the next choice.
      }
    }
    return '';
  }

  async function getSystemAudioStream() {
    // Different Chromium/macOS builds accept different constraint shapes.
    const attempts = [
      { video: true, audio: true },
      { video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
      { video: { width: 1, height: 1 }, audio: true }
    ];
    let lastError = null;
    for (const attempt of attempts) {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          ...attempt,
          systemAudio: 'include',
          selfBrowserSurface: 'exclude'
        });
      } catch (error) {
        if (error && error.name === 'NotAllowedError') throw error;
        lastError = error;
        continue;
      }
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length > 0) {
        // The video track is required to open the capture, but we never need
        // its frames. Remove and stop it: Chromium rejects MediaRecorder.start()
        // with an audio-only MIME type when the stream still has a video track.
        for (const track of stream.getVideoTracks()) {
          try {
            track.enabled = false;
            stream.removeTrack(track);
          } catch {
            // The track may already be gone.
          }
          try {
            track.stop();
          } catch {
            // The track may already be stopped.
          }
        }
        try {
          audioTracks[0].contentHint = 'speech';
        } catch {
          // Optional hint only.
        }
        return stream;
      }
      stream.getTracks().forEach((track) => track.stop());
      lastError = new Error('SYSTEM_AUDIO_MISSING');
    }
    if (lastError && lastError.message === 'SYSTEM_AUDIO_MISSING') throw lastError;
    throw lastError || new Error('SYSTEM_AUDIO_MISSING');
  }

  async function getMicrophoneStream() {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
  }

  function describeCaptureError(error, useSystem, useMic) {
    const name = (error && error.name) || '';
    const message = (error && error.message) || '';
    const platform = (state.bootstrap && state.bootstrap.platform) || '';
    const source = error && error.captureSource;

    if (source === 'system' || message === 'SYSTEM_AUDIO_MISSING') {
      if (name === 'NotAllowedError') {
        return 'Permission to capture system audio was denied. Allow screen and system-audio access for this app, then try again. On macOS, allow Screen & System Audio Recording in System Settings → Privacy & Security. You can also turn off "Zoom / system audio" to record with the microphone only.';
      }
      if (platform === 'darwin') {
        return 'System audio could not be captured. macOS 14.2 or newer is needed. Open System Settings → Privacy & Security → Screen & System Audio Recording, allow this app (or Terminal/Electron when running from source), then quit and reopen it. You can also turn off "Zoom / system audio" to record with the microphone only.';
      }
      if (platform === 'linux') {
        return 'System audio could not be captured. Make sure Zoom plays through this computer\'s speakers or headphones and that PipeWire or PulseAudio is running. You can also turn off "Zoom / system audio" to record with the microphone only.';
      }
      return 'System audio could not be captured. Make sure Zoom plays through this computer\'s speakers or headphones, not a phone or another device, then try again. You can also turn off "Zoom / system audio" to record with the microphone only.';
    }

    if (source === 'mic') {
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        return 'Microphone permission was denied. Allow microphone access for this app, or turn off "My microphone" and try again.';
      }
      return 'No microphone was found, or it is busy in another app. Connect a microphone, close other apps that use it, or turn off "My microphone" to record only the Zoom audio.';
    }

    return `Could not start recording: ${message || name || 'unknown error'}`;
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const step = 0x8000;
    for (let index = 0; index < bytes.length; index += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
    }
    return btoa(binary);
  }

  function showRecordWarning(message) {
    const alert = $('recordAlert');
    alert.textContent = message;
    alert.classList.remove('hidden');
  }

  function hideRecordWarning() {
    const alert = $('recordAlert');
    alert.textContent = '';
    alert.classList.add('hidden');
  }

  function showRecordError(message) {
    const alert = $('recordError');
    alert.textContent = message;
    alert.classList.remove('hidden');
  }

  function hideRecordAlerts() {
    hideRecordWarning();
    const error = $('recordError');
    error.textContent = '';
    error.classList.add('hidden');
  }

  function updateRecordSize() {
    if (!state.recording) return;
    const bytes = state.recording.entries.reduce((sum, entry) => sum + (entry.bytes || 0), 0);
    state.recording.lastBytes = bytes;
    const parts = [`Saved: ${formatMegabytes(bytes)}`];
    if (state.elapsedMs > 0 && bytes > 0) {
      const bytesPerMs = bytes / state.elapsedMs;
      const fullThreeHours = bytesPerMs * 3 * 60 * 60 * 1000;
      parts.push(`3-hour estimate: about ${formatMegabytes(fullThreeHours)}`);
    }
    $('recordSize').textContent = parts.join(' · ');
  }

  function createRecorderEntry(stream, fileKey, sessionId, mimeType) {
    const options = { audioBitsPerSecond: 64000 };
    if (mimeType) options.mimeType = mimeType;
    const recorder = new MediaRecorder(stream, options);
    const entry = { fileKey, recorder, chain: Promise.resolve(), error: null, bytes: 0 };

    recorder.addEventListener('dataavailable', (event) => {
      if (!event.data || event.data.size === 0) return;
      const blob = event.data;
      entry.chain = entry.chain.then(async () => {
        const buffer = await blob.arrayBuffer();
        const base64 = bytesToBase64(new Uint8Array(buffer));
        const result = await api.appendChunk({ sessionId, fileKey, chunk: base64 });
        entry.bytes = result.bytes;
        updateRecordSize();
      }).catch((error) => {
        entry.error = error;
        showRecordError(`Part of the audio could not be saved: ${friendlyError(error)} Stop the recording and check the free space on your disk.`);
      });
    });

    recorder.addEventListener('error', (event) => {
      const error = (event && event.error) || new Error('The audio recorder stopped with an error.');
      entry.error = error;
      showRecordError(`The audio recorder had a problem: ${friendlyError(error)}`);
    });

    return entry;
  }

  function watchAudioTracks(streams) {
    for (const stream of streams) {
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (!state.recording) return;
          showRecordError('An audio source stopped. If Zoom is still playing, stop this recording and start a new one so the rest of the class is saved.');
        });
      }
    }
  }

  function stopMeters() {
    if (state.media.meterTimer) {
      clearInterval(state.media.meterTimer);
      state.media.meterTimer = null;
    }
    state.media.meterDefs = [];
    if (state.media.audioContext) {
      try {
        state.media.audioContext.close().catch(() => {});
      } catch {
        // Already closed.
      }
      state.media.audioContext = null;
    }
  }

  function resetMeterRow(rowId, barId, stateId) {
    $(rowId).classList.remove('hidden');
    $(barId).style.width = '2%';
    const stateEl = $(stateId);
    stateEl.textContent = 'Waiting for sound';
    stateEl.classList.remove('active');
  }

  async function setupMeters(systemStream, micStream) {
    stopMeters();
    resetMeterRow('systemMeterRow', 'systemMeterBar', 'systemMeterState');
    resetMeterRow('micMeterRow', 'micMeterBar', 'micMeterState');
    $('systemMeterRow').classList.toggle('hidden', !systemStream);
    $('micMeterRow').classList.toggle('hidden', !micStream);
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const context = new AudioCtx();
      state.media.audioContext = context;
      try {
        await context.resume();
      } catch {
        // The state change handler below tries again.
      }
      const definitions = [];
      const add = (stream, key, barId, stateId) => {
        if (!stream) return;
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.65;
        source.connect(analyser);
        definitions.push({
          key,
          analyser,
          data: new Float32Array(analyser.fftSize),
          bar: $(barId),
          label: $(stateId),
          lastSound: Date.now(),
          everLoud: false
        });
      };
      add(systemStream, 'system', 'systemMeterBar', 'systemMeterState');
      add(micStream, 'mic', 'micMeterBar', 'micMeterState');
      state.media.meterDefs = definitions;
      context.addEventListener('statechange', () => {
        if (context.state === 'suspended' && state.recording) context.resume().catch(() => {});
      });
      state.media.meterTimer = setInterval(updateMeters, 150);
    } catch (error) {
      console.warn('Audio level meter is not available:', error);
    }
  }

  function updateMeters() {
    if (!state.recording) return;
    const now = Date.now();
    for (const definition of state.media.meterDefs) {
      let rms = 0;
      try {
        definition.analyser.getFloatTimeDomainData(definition.data);
        let sum = 0;
        for (let index = 0; index < definition.data.length; index += 1) {
          sum += definition.data[index] * definition.data[index];
        }
        rms = Math.sqrt(sum / definition.data.length);
      } catch {
        continue;
      }
      const db = 20 * Math.log10(rms + 1e-8);
      const percent = rms < 0.0008 ? 2 : clamp(Math.round(((db + 58) / 52) * 100), 4, 100);
      definition.bar.style.width = `${percent}%`;
      const loud = rms > 0.006;
      if (loud) {
        definition.lastSound = now;
        definition.everLoud = true;
      }
      const active = loud || now - definition.lastSound < 2200;
      definition.label.textContent = active ? 'Sound detected' : 'Quiet';
      definition.label.classList.toggle('active', active);
    }

    const systemMeter = state.media.meterDefs.find((definition) => definition.key === 'system');
    if (systemMeter) {
      if (systemMeter.everLoud) {
        if (!$('recordAlert').classList.contains('hidden')) hideRecordWarning();
      } else if (now - state.recording.startedAt > 15000) {
        showRecordWarning('No class sound has been detected yet. Check that Zoom audio plays through this computer\'s speakers or headphones. If Zoom uses another speaker or headset, switch it to the default output.');
      }
    }
  }

  function cleanupMedia(extraStreams = []) {
    stopMeters();
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    const streams = new Set(extraStreams);
    if (state.recording) {
      for (const stream of state.recording.streams) streams.add(stream);
    }
    for (const stream of streams) {
      if (!stream) continue;
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Track already stopped.
        }
      }
    }
    window.removeEventListener('beforeunload', beforeUnloadHandler);
  }

  function beforeUnloadHandler(event) {
    if (state.recording) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  function updateTimer() {
    if (!state.recording) return;
    state.elapsedMs = Date.now() - state.recording.startedAt;
    $('timer').textContent = formatClock(state.elapsedMs);
    updateRecordSize();
  }

  async function startRecording() {
    if (state.recording || state.startBusy) return;
    hideHomeAlert();
    if (!state.bootstrap || !state.bootstrap.pythonReady) {
      showHomeAlert('The speech helper is not set up yet. Close the app and run the install script for your computer (see the README), then open the app again.', 'error');
      return;
    }
    if (!window.MediaRecorder) {
      showHomeAlert('This computer does not support audio recording inside the app. Please check the installation steps in the README.', 'error');
      return;
    }
    const useSystem = $('systemToggle').checked;
    const useMic = $('micToggle').checked;
    if (!useSystem && !useMic) {
      showHomeAlert('Choose at least one audio source: Zoom / system audio, your microphone, or both.', 'error');
      return;
    }

    const title = ($('titleInput').value || '').trim() || 'Zoom Class';
    state.startBusy = true;
    refreshStartButton();

    let systemStream = null;
    let micStream = null;
    let session = null;
    const entries = [];
    try {
      if (useSystem) {
        try {
          systemStream = await getSystemAudioStream();
        } catch (error) {
          error.captureSource = 'system';
          throw error;
        }
      }
      if (useMic) {
        try {
          micStream = await getMicrophoneStream();
        } catch (error) {
          error.captureSource = 'mic';
          throw error;
        }
      }
      const files = [];
      if (systemStream) files.push('system');
      if (micStream) files.push('mic');
      if (files.length === 0) throw new Error('SYSTEM_AUDIO_MISSING');

      session = await api.startRecording({ title, files });
      const mimeType = preferredMimeType();
      if (systemStream) entries.push(createRecorderEntry(systemStream, 'system', session.id, mimeType));
      if (micStream) entries.push(createRecorderEntry(micStream, 'mic', session.id, mimeType));
      for (const entry of entries) entry.recorder.start(10000);

      const recordingState = {
        session,
        entries,
        streams: [systemStream, micStream].filter(Boolean),
        startedAt: Date.now(),
        useSystem: Boolean(systemStream),
        useMic: Boolean(micStream),
        lastBytes: 0
      };
      state.recording = recordingState;
      state.elapsedMs = 0;
      state.stopping = false;

      try {
        localStorage.setItem('classCompanion.title', title);
      } catch {
        // Not important.
      }

      $('recTitle').textContent = session.title;
      $('timer').textContent = '00:00:00';
      $('recordSize').textContent = '';
      hideRecordAlerts();
      resetStopButton();
      watchAudioTracks(recordingState.streams);
      setupMeters(systemStream, micStream);
      state.timerId = setInterval(updateTimer, 500);
      window.addEventListener('beforeunload', beforeUnloadHandler);
      showView('recording');
    } catch (error) {
      for (const entry of entries) {
        try {
          if (entry.recorder.state !== 'inactive') entry.recorder.stop();
        } catch {
          // Ignore cleanup errors.
        }
      }
      cleanupMedia([systemStream, micStream].filter(Boolean));
      state.recording = null;
      if (session) await api.cancelRecording({ sessionId: session.id }).catch(() => {});
      state.startBusy = false;
      refreshStartButton();
      showHomeAlert(describeCaptureError(error, useSystem, useMic), 'error');
      return;
    }
    state.startBusy = false;
    refreshStartButton();
  }

  function resetStopButton() {
    const button = $('stopBtn');
    button.disabled = false;
    button.textContent = 'Stop and make summary';
  }

  async function stopRecording() {
    if (!state.recording || state.stopping) return;
    const rec = state.recording;
    const confirmed = window.confirm(`Stop recording "${rec.session.title}" and make the summary now?`);
    if (!confirmed) return;

    state.stopping = true;
    const button = $('stopBtn');
    button.disabled = true;
    button.textContent = 'Finishing audio…';
    state.elapsedMs = Math.max(0, Date.now() - rec.startedAt);
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    $('timer').textContent = formatClock(state.elapsedMs);

    let stopped = null;
    let stopError = null;
    try {
      const stopOne = (entry) => new Promise((resolve) => {
        if (entry.recorder.state === 'inactive') {
          resolve();
          return;
        }
        entry.recorder.addEventListener('stop', () => resolve(), { once: true });
        try {
          entry.recorder.stop();
        } catch {
          resolve();
        }
      });
      await Promise.all(rec.entries.map(stopOne));
      await Promise.all(rec.entries.map((entry) => entry.chain.catch(() => {})));
      cleanupMedia(rec.streams);
      stopped = await api.stopRecording({ sessionId: rec.session.id, durationMs: state.elapsedMs });
    } catch (error) {
      stopError = error;
      cleanupMedia(rec.streams);
    }

    const audioDurations = {};
    for (const entry of rec.entries) audioDurations[entry.fileKey] = state.elapsedMs;
    const job = {
      dir: rec.session.dir,
      title: rec.session.title,
      durationMs: state.elapsedMs,
      startedAt: rec.session.startedAt,
      files: rec.session.files,
      audioDurations
    };

    state.recording = null;
    state.stopping = false;
    resetStopButton();

    if (stopError || !stopped) {
      state.lastJob = job;
      showErrorView(friendlyError(stopError) || 'The recording could not be closed cleanly.', job);
      return;
    }

    job.dir = stopped.dir;
    job.title = stopped.title;
    job.startedAt = stopped.startedAt;
    job.files = stopped.files;
    await beginProcessing(job);
  }

  /* ------------------------------------------------------------------------ */
  /* Processing                                                               */
  /* ------------------------------------------------------------------------ */

  function clearProcTimer() {
    if (state.procTimer) {
      clearInterval(state.procTimer);
      state.procTimer = null;
    }
  }

  function updateProcElapsed() {
    if (state.view !== 'processing') return;
    $('procElapsed').textContent = formatElapsed((Date.now() - state.procStart) / 1000);
  }

  function showProcWarning(message) {
    const warning = $('procWarning');
    warning.textContent = message;
    warning.classList.remove('hidden');
  }

  async function beginProcessing(job) {
    state.lastJob = job;
    state.processingJob = job;
    state.done = null;
    $('procHeading').textContent = 'Making your summary…';
    $('procMessage').textContent = 'Starting the local speech helper…';
    $('progressBar').style.width = '0%';
    $('progressTrack').setAttribute('aria-valuenow', '0');
    $('procPercent').textContent = '0%';
    $('procElapsed').textContent = '0 sec';
    $('procWarning').classList.add('hidden');
    $('procWarning').textContent = '';
    $('procNote').textContent = 'The first run downloads the Whisper speech model once. After that, transcription runs fully offline.';
    $('cancelBtn').disabled = false;
    $('cancelBtn').textContent = 'Cancel summary';
    showView('processing');
    state.procStart = Date.now();
    clearProcTimer();
    state.procTimer = setInterval(updateProcElapsed, 1000);
    try {
      await api.startProcessing(job);
    } catch (error) {
      finishProcessingWithError(friendlyError(error), job);
    }
  }

  function handleProcessingEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'progress') {
      if (state.view !== 'processing') return;
      const percent = clamp(Number(event.percent) || 0, 0, 100);
      $('progressBar').style.width = `${percent}%`;
      $('progressTrack').setAttribute('aria-valuenow', String(Math.round(percent)));
      $('procPercent').textContent = `${Math.round(percent)}%`;
      if (event.message) $('procMessage').textContent = event.message;
      if (event.stage === 'transcribe' && percent < 75) {
        $('procNote').textContent = 'Transcription runs locally in 10-minute parts to keep memory use low. Please keep this window open.';
      } else if (event.stage === 'summary') {
        $('procNote').textContent = 'The summary step reads the whole transcript, so the main topics and highlights stay in class order.';
      } else if (event.stage === 'write') {
        $('procNote').textContent = 'Writing summary.md, summary.txt, and the transcript files to your Class Notes folder.';
      }
      return;
    }
    if (event.type === 'warning') {
      if (state.view === 'processing') showProcWarning(event.message || 'A warning was reported.');
      return;
    }
    if (event.type === 'done') {
      if (state.view === 'processing') finishProcessingWithDone(event);
      return;
    }
    if (event.type === 'error') {
      if (state.view === 'processing') {
        finishProcessingWithError(event.message || 'The summary could not be made.', state.processingJob);
      }
      return;
    }
    if (event.type === 'cancelled') {
      if (state.view === 'processing') finishProcessingCancelled();
    }
  }

  function finishProcessingWithDone(result) {
    clearProcTimer();
    const job = state.processingJob;
    state.processingJob = null;
    state.lastJob = null;
    state.done = { ...result, files: job ? job.files : [] };

    $('doneTitle').textContent = result.title || 'Your class summary is ready.';
    let meta = result.duration_label || '';
    if (result.engine_label) meta += `${meta ? ' · ' : ''}${result.engine_label}`;
    if (result.elapsed_seconds) meta += `${meta ? ' · ' : ''}made in ${formatElapsed(result.elapsed_seconds)}`;
    $('doneMeta').textContent = meta;
    $('donePath').textContent = `Saved in: ${result.dir}`;

    const warning = $('doneWarning');
    if (Array.isArray(result.warnings) && result.warnings.length > 0) {
      warning.textContent = result.warnings.join(' ');
      warning.classList.remove('hidden');
    } else {
      warning.classList.add('hidden');
      warning.textContent = '';
    }

    $('summaryPreview').textContent = 'Loading preview…';
    showView('done');
    api.readSummary(result.dir)
      .then((data) => {
        if (state.done && state.done.dir === result.dir && state.view === 'done') {
          $('summaryPreview').textContent = data.text;
          $('summaryPreview').scrollTop = 0;
        }
      })
      .catch((error) => {
        if (state.done && state.done.dir === result.dir && state.view === 'done') {
          $('summaryPreview').textContent = `Preview is not available here. Use the buttons above to open the summary file. (${friendlyError(error)})`;
        }
      });
  }

  function finishProcessingWithError(message, job) {
    clearProcTimer();
    state.processingJob = null;
    showErrorView(message || 'The summary could not be made.', job || null);
  }

  function finishProcessingCancelled() {
    clearProcTimer();
    state.processingJob = null;
    $('cancelBtn').disabled = false;
    $('cancelBtn').textContent = 'Cancel summary';
    refreshStartButton();
    showView('home');
    showHomeAlert('Summary cancelled. Your recorded audio is still saved in the Class Notes folder.', 'info');
  }

  async function cancelCurrentProcessing() {
    if (state.view !== 'processing') return;
    const confirmed = window.confirm('Cancel making the summary? The recorded audio will be kept, but no summary will be written.');
    if (!confirmed) return;
    $('cancelBtn').disabled = true;
    $('cancelBtn').textContent = 'Cancelling…';
    $('procMessage').textContent = 'Cancelling the summary…';
    try {
      const result = await api.cancelProcessing();
      if (result && result.cancelled === false) {
        $('cancelBtn').disabled = false;
        $('cancelBtn').textContent = 'Cancel summary';
      }
    } catch (error) {
      showProcWarning(friendlyError(error));
      $('cancelBtn').disabled = false;
      $('cancelBtn').textContent = 'Cancel summary';
    }
  }

  function showErrorView(message, job) {
    state.lastJob = job || null;
    $('errorMessage').textContent = message || 'The summary could not be made.';
    $('retryBtn').classList.toggle('hidden', !state.lastJob);
    $('errorFolderBtn').classList.toggle('hidden', !(state.lastJob && state.lastJob.dir));
    showView('error');
  }

  /* ------------------------------------------------------------------------ */
  /* Done, retry, open files                                                  */
  /* ------------------------------------------------------------------------ */

  async function openFromState(key) {
    const result = state.done;
    if (!result || !result[key]) return;
    try {
      await api.openPath(result[key]);
    } catch (error) {
      showToast(`Could not open the file: ${friendlyError(error)}`);
    }
  }

  async function openFolderForJob(job) {
    if (!job || !job.dir) return;
    try {
      await api.openPath(job.dir);
    } catch (error) {
      showToast(`Could not open the folder: ${friendlyError(error)}`);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Settings                                                                 */
  /* ------------------------------------------------------------------------ */

  function updateGeminiKeyUi() {
    const hint = $('geminiKeyHint');
    const removeButton = $('removeKeyBtn');
    const input = $('geminiKey');
    if (state.clearGeminiKey) {
      hint.textContent = 'The saved key will be removed when you save.';
      removeButton.classList.add('hidden');
      input.placeholder = 'Paste your free key';
    } else if (state.settingsHasSavedKey) {
      hint.textContent = 'A key is saved on this computer. Leave the field empty to keep it.';
      removeButton.classList.remove('hidden');
      input.placeholder = 'Saved key (leave empty to keep)';
    } else {
      hint.textContent = 'No key is saved.';
      removeButton.classList.add('hidden');
      input.placeholder = 'Paste your free key';
    }
  }

  function toggleEngineFields() {
    const engine = $('engineSelect').value;
    $('ollamaFields').classList.toggle('hidden', engine !== 'ollama');
    $('geminiFields').classList.toggle('hidden', engine !== 'gemini');
  }

  function updateModelHelp() {
    $('modelHelp').textContent = MODEL_HELP[$('modelSelect').value] || MODEL_HELP.small;
  }

  function populateSettingsForm(settings) {
    $('engineSelect').value = settings.summaryEngine;
    $('ollamaUrl').value = settings.ollamaUrl;
    $('ollamaModel').value = settings.ollamaModel;
    $('geminiModel').value = settings.geminiModel;
    $('geminiKey').value = '';
    $('modelSelect').value = settings.model;
    $('languageInput').value = settings.language === 'auto' ? '' : settings.language;
    state.settingsHasSavedKey = Boolean(settings.hasGeminiKey);
    state.clearGeminiKey = false;
    toggleEngineFields();
    updateGeminiKeyUi();
    updateModelHelp();
  }

  function openSettings() {
    if (!state.settings) return;
    populateSettingsForm(state.settings);
    const error = $('settingsError');
    error.classList.add('hidden');
    error.textContent = '';
    const modal = $('settingsModal');
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => $('engineSelect').focus(), 30);
  }

  function closeSettings() {
    const modal = $('settingsModal');
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
  }

  async function saveSettings() {
    const error = $('settingsError');
    error.classList.add('hidden');
    error.textContent = '';

    const engine = $('engineSelect').value;
    const key = $('geminiKey').value.trim();
    const ollamaUrl = $('ollamaUrl').value.trim();
    const ollamaModel = $('ollamaModel').value.trim();
    const geminiModel = $('geminiModel').value.trim();

    if (engine === 'gemini') {
      if (!key && (!state.settingsHasSavedKey || state.clearGeminiKey)) {
        error.textContent = 'Add a Gemini API key, or choose Built-in to make summaries offline.';
        error.classList.remove('hidden');
        return;
      }
      if (!geminiModel) {
        error.textContent = 'Enter a Gemini model name, for example gemini-2.5-flash.';
        error.classList.remove('hidden');
        return;
      }
    }
    if (engine === 'ollama') {
      if (!/^https?:\/\/[^\s]+$/i.test(ollamaUrl) || !ollamaModel) {
        error.textContent = 'Enter the Ollama address (for example http://localhost:11434) and a model name.';
        error.classList.remove('hidden');
        return;
      }
    }

    const payload = {
      summaryEngine: engine,
      model: $('modelSelect').value,
      language: $('languageInput').value.trim() || 'auto',
      ollamaUrl: ollamaUrl || 'http://localhost:11434',
      ollamaModel: ollamaModel || 'qwen2.5:3b',
      geminiModel: geminiModel || 'gemini-2.5-flash',
      clearGeminiKey: state.clearGeminiKey
    };
    if (key) payload.geminiKey = key;

    const button = $('saveSettingsBtn');
    button.disabled = true;
    try {
      const saved = await api.saveSettings(payload);
      state.settings = saved;
      if (state.bootstrap) state.bootstrap.settings = saved;
      populateSettingsForm(saved);
      updateHomeHints();
      closeSettings();
      showToast('Settings saved.');
    } catch (saveError) {
      error.textContent = `Could not save settings: ${friendlyError(saveError)}`;
      error.classList.remove('hidden');
    } finally {
      button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Events and startup                                                       */
  /* ------------------------------------------------------------------------ */

  function bindEvents() {
    $('startBtn').addEventListener('click', startRecording);
    $('stopBtn').addEventListener('click', stopRecording);
    $('titleInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') startRecording();
    });
    $('systemToggle').addEventListener('change', hideHomeAlert);
    $('micToggle').addEventListener('change', hideHomeAlert);

    $('settingsBtn').addEventListener('click', openSettings);
    $('closeSettingsIcon').addEventListener('click', closeSettings);
    $('cancelSettingsBtn').addEventListener('click', closeSettings);
    $('saveSettingsBtn').addEventListener('click', saveSettings);
    $('engineSelect').addEventListener('change', toggleEngineFields);
    $('modelSelect').addEventListener('change', updateModelHelp);
    $('geminiKey').addEventListener('input', () => {
      if ($('geminiKey').value.trim()) {
        state.clearGeminiKey = false;
        $('geminiKeyHint').textContent = 'A new key will be saved.';
        $('removeKeyBtn').classList.add('hidden');
      } else {
        updateGeminiKeyUi();
      }
    });
    $('removeKeyBtn').addEventListener('click', () => {
      state.clearGeminiKey = true;
      $('geminiKey').value = '';
      updateGeminiKeyUi();
    });
    document.querySelectorAll('[data-close="settings"]').forEach((element) => {
      element.addEventListener('click', closeSettings);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('settingsModal').classList.contains('hidden')) closeSettings();
    });
    document.querySelectorAll('.link-btn[data-url]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.openUrl(button.dataset.url);
        } catch (error) {
          showToast(`Could not open the link: ${friendlyError(error)}`);
        }
      });
    });

    $('cancelBtn').addEventListener('click', cancelCurrentProcessing);
    $('openTxtBtn').addEventListener('click', () => openFromState('summary_txt'));
    $('openMdBtn').addEventListener('click', () => openFromState('summary_md'));
    $('openTranscriptBtn').addEventListener('click', () => openFromState('transcript_txt'));
    $('openFolderBtn').addEventListener('click', () => openFolderForJob(state.done));
    $('newClassBtn').addEventListener('click', () => {
      state.done = null;
      state.lastJob = null;
      $('titleInput').value = '';
      hideHomeAlert();
      refreshStartButton();
      showView('home');
      $('titleInput').focus();
    });

    $('retryBtn').addEventListener('click', () => {
      if (state.lastJob) beginProcessing(state.lastJob);
    });
    $('errorFolderBtn').addEventListener('click', () => openFolderForJob(state.lastJob));
    $('errorHomeBtn').addEventListener('click', () => {
      refreshStartButton();
      showView('home');
    });
  }

  async function init() {
    bindEvents();
    api.onProcessingEvent(handleProcessingEvent);
    try {
      const boot = await api.getBootstrap();
      state.bootstrap = boot;
      state.settings = boot.settings;
      $('notesDir').textContent = boot.classNotesDir;
      $('versionLine').textContent = `Version ${boot.version}`;
      try {
        $('titleInput').value = localStorage.getItem('classCompanion.title') || '';
      } catch {
        // Not important.
      }
      populateSettingsForm(boot.settings);
      updateHomeHints();
      refreshStartButton();
      showStartupHints();
    } catch (error) {
      showHomeAlert(`Class Companion could not start correctly: ${friendlyError(error)}`, 'error');
      refreshStartButton();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

# Class Companion

Record a full Zoom class on your computer. Get a clean transcript and a clear summary with:

- a short overview of the class
- the main topics in order
- key points and definitions
- exam and assignment notes
- questions asked
- a short list of highlights

Everything is saved as **Markdown** and **plain text**. No account and no paid API key are needed.

---

## What you need

You install these **once**:

| Need | Why | Where to get it |
| --- | --- | --- |
| **Node.js 22 LTS** | Runs the desktop window. | <https://nodejs.org> |
| **Python 3.10, 3.11, or 3.12** | Runs the local speech-to-text helper. | <https://www.python.org/downloads/> |
| Internet for setup and the first class | Downloads the app parts and the speech model once. | — |

After setup, recording, transcription, and the built-in summary work **offline**.

**Downloads you should expect on the first run**

- Electron desktop runtime: about 100–120 MB. Downloaded once during setup.
- Whisper speech model: about 75 MB for **Tiny**, about 150 MB for **Base** (default), about 500 MB for **Small**, or about 1.5 GB for **Medium**. Downloaded once on your first class and stored in `python/models/` inside this folder.
- The built-in summary needs **no model download and no key**.

---

## Install and run

### Windows 10 or 11

1. Install **Node.js LTS** from <https://nodejs.org> (use the Windows installer and keep the default options).
2. Install **Python 3.12** from <https://www.python.org/downloads/>. On the first installer screen, tick **"Add python.exe to PATH"**.
3. Open this project folder. Double-click **`Install-Windows.bat`**. Wait for it to finish. It creates the Python environment, installs the app parts, and downloads the desktop runtime.
4. Double-click **`Start-Windows.bat`**. The Class Companion window opens.

No audio driver or virtual cable is needed for Zoom audio. Windows captures the sound that this computer plays.

### macOS (14.2 Sonoma or newer)

System audio capture on a Mac needs **macOS 14.2 or newer**.

1. Install **Node.js LTS** from <https://nodejs.org> (macOS installer).
2. Install **Python 3.12** from <https://www.python.org/downloads/macos/>.
3. Open this project folder. Double-click **`Install-Mac.command`** and wait for it to finish.
   - If macOS says the file cannot be opened, right-click it and choose **Open**. If it still does not run, open Terminal in this folder and run `chmod +x Install-Mac.command Start-Mac.command`, then double-click again.
4. Double-click **`Start-Mac.command`**.
5. The first time you record, allow **Screen & System Audio Recording** and **Microphone** when macOS asks. If it does not ask, open **System Settings → Privacy & Security → Screen & System Audio Recording**, turn on the app (or Terminal/Electron when running from source), then **quit and reopen** the app. Do the same under **Microphone**.
   - macOS only applies a new permission after the app starts again.

On macOS 13 or older, system audio capture is not available. Turn off **Zoom / system audio** in the app and use the microphone only.

### Linux

Use **Node.js 22** or newer and **Python 3.10–3.12**. On Ubuntu 24.04, the Node.js package in the default system repo is too old. One way to get Node.js 22:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs python3 python3-venv
```

Then, in this project folder:

```bash
bash install-linux.sh
bash start-linux.sh
```

System audio capture uses PipeWire or PulseAudio. If the normal start fails with a sandbox error, try:

```bash
bash start-linux.sh --no-sandbox
```

Use that option only if the normal start fails.

---

## Run a class

1. Join your Zoom class. Make sure the class sound plays through **this computer's speakers or headphones**, not through your phone or another device.
2. Open Class Companion with `Start-Windows.bat`, `Start-Mac.command`, or `bash start-linux.sh`.
3. Type a class title if you want one (for example, "Biology 101 – Cell Division").
4. Keep **Zoom / system audio** on. Keep **My microphone** on if you may ask questions; turn it off if you only want to listen. Headphones give the cleanest transcript when the microphone is on, because the microphone will not pick up the teacher from your speakers.
5. Click **Start recording**. On macOS, allow permissions if asked.
6. Check that the **Class audio** level bar moves and says **Sound detected** when your teacher talks. Then switch to Zoom and listen as usual.
   - Keep the Class Companion window open. You can move it behind Zoom, but do not close it.
   - The app stops the computer from sleeping while it records. Keep the laptop plugged in and awake.
   - Audio is saved to disk every 10 seconds, so a 3-hour class does not build up in memory. A 3-hour class with both sources is about 170 MB.
7. When class ends, switch back to Class Companion and click **Stop and make summary**.
8. Wait while the local speech model makes the transcript and the summary.
   - The first class downloads the Whisper model once. With the default **Base** model, a 5-minute class usually takes under 1 minute on a laptop, and a 3-hour class takes about 10–25 minutes. **Tiny** is faster; **Small** and **Medium** are more accurate but slower.
   - You can leave the window open and do other light work. Do not close the app.
9. When it says **Summary ready**, click:
   - **Open summary (text)** for `summary.txt` (opens in Notepad, TextEdit, etc.)
   - **Open Markdown** for `summary.md`
   - **Open transcript** for `transcript.txt`
   - **Open folder** to see every file

If you need to stop early, click **Cancel summary**. The recorded audio stays in the class folder, but no summary is written.

---

## Where the summary files go

Everything is saved on this computer in your **Documents** folder:

```text
Documents/
  Class Notes/
    2026-12-18 09-00 - Biology 101/
      summary.md          <- clean summary with headings and bold text
      summary.txt         <- the same summary in plain text
      transcript.md       <- speaker turns with timestamps
      transcript.txt      <- transcript in plain text
      transcript.json     <- transcript data with start/end times
      summary.json        <- structured summary data
      class-audio.webm    <- Zoom / system audio recording
      mic-audio.webm      <- your microphone recording (if enabled)
      session.json        <- recording details
      processing.log      <- technical log for troubleshooting
```

Typical full paths:

- **Windows:** `C:\Users\<you>\Documents\Class Notes\...`
- **macOS:** `/Users/<you>/Documents/Class Notes/...`
- **Linux:** `/home/<you>/Documents/Class Notes/...`

The app shows the exact folder on the **Summary ready** screen.

---

## What the summary contains

```text
# Class Summary: Biology 101 – Cell Division

## Overview
## Main Topics (in order)
## Key Points and Definitions
### Key Points
### Definitions
## Exam and Assignment Notes
## Questions Asked
## Highlights
```

Every topic, bullet, question, and highlight has a timestamp, so you can jump to that part of the class audio.

### How speaker turns work

The app records two separate sources when both are on:

- **Zoom / system audio** becomes **"Teacher / class"**.
- **Your microphone** becomes **"You (mic)"**.

The transcript merges these sources by time into speaker turns. The tool **does not guess which student inside Zoom spoke**. Local Whisper has no voice identification. If several students speak, they all appear under "Teacher / class" with timestamps.

---

## Summary styles

Open **Settings** in the app to choose how the summary is written.

### 1. Built-in — offline, no key, no download (default)

This is a local extractive summarizer. It picks the most useful sentences the teacher actually said and groups them as overview, topics, key points, definitions, exam notes, questions, and highlights.

- Works offline and has no extra download.
- Fast, even for a 3-hour class.
- Uses the teacher's wording, so it can miss some nuance and may include a rough sentence here and there. Check the transcript or recording for important details.

### 2. Local AI model with Ollama — free, no key, local

Use this if you want an AI language model to rewrite and combine ideas, without sending anything to the cloud.

1. Install Ollama from <https://ollama.com/download>.
2. Open a terminal (Command Prompt, Terminal, etc.) and run `ollama pull qwen2.5:3b`.
3. In Class Companion, open **Settings → Summary style → Local AI model — free with Ollama**.
4. Keep the address `http://localhost:11434` and model `qwen2.5:3b` (or the model you pulled).
5. Save and run a class as usual.

A 3-hour class can take a long time with a small local model. If Ollama is not running or the model is missing, the app automatically uses the built-in summary and shows a note on the summary screen and in the summary file.

### 3. Google Gemini — optional free API key

Use this if you want the clearest wording and have a Google account. The free tier has usage limits and does not need a payment card.

1. Go to <https://aistudio.google.com/app/apikey> and create a free API key.
2. In Class Companion, open **Settings → Summary style → Google Gemini**.
3. Paste the key. Keep the model name `gemini-2.5-flash` unless you know another model you want to use.
4. Save and run a class as usual.

When Gemini is selected, the **class transcript** is sent to Google to write the summary. The audio is not sent. The key is stored with your operating system's secure storage when available. If the key is missing, invalid, or the free limit is reached, the app falls back to the built-in summary and shows a note.

### Speech-to-text settings

- **Whisper model:** Tiny (fastest), Base (default, fast), Small (more accurate), Medium (most accurate, slowest).
- **Summary style:** Keep **Built-in** for an instant summary with no waiting. Ollama and Gemini call an AI model and add extra time.
- **Language:** Leave blank or `auto` for most classes. You can type a code such as `en`, `hi`, or `es` if auto-detection gives a wrong result.

You set these once. The settings apply to the next class you record.

---

## If something goes wrong

**The app says "The speech helper is not set up yet."**
Close the app and run the install file for your system again (`Install-Windows.bat`, `Install-Mac.command`, or `bash install-linux.sh`). Then reopen the app.

**I see no "Sound detected" on the Class audio bar.**
Check that Zoom is using this computer's speakers or headphones. In Zoom, open **Audio settings** and pick the same speaker as your system default. Unmute Zoom and raise the volume. If Zoom plays on a phone or a different device, this app cannot hear it. If your headset has its own output device, make it the default output while you record.

**"System audio could not be captured."**
- **Windows:** Make sure Zoom plays through the computer's speakers or headphones. Then try again. As a fallback, turn off **Zoom / system audio** and record with your microphone only.
- **macOS:** Use macOS 14.2 or newer. Allow **Screen & System Audio Recording**, then quit and reopen the app. If the permission list does not show the app, run it from Terminal/Electron and allow Terminal/Electron instead.
- **Linux:** Make sure PipeWire or PulseAudio is running. If it still fails, turn off **Zoom / system audio** and use the microphone only.

**Microphone permission was denied.**
Allow microphone access for the app in your system privacy settings. On macOS, also check **System Settings → Privacy & Security → Microphone**. Or turn off **My microphone** and record only the class audio.

**The first class is stuck on "Loading the Whisper model".**
The model is downloading. It needs internet for this one time. A slow connection can take several minutes. If it fails, check your internet connection and click **Try again**. You can also delete the incomplete folder inside `python/models/` and try again. The model is stored in `python/models/` in this project folder.

**Transcription is too slow.**
Open **Settings**, choose the **Tiny** or **Base** model, save, and try a new class. For the fastest summary, also set **Summary style** to **Built-in** (no AI call). Close other heavy apps. A 3-hour class on a typical laptop takes tens of minutes with Base; this is normal for local transcription on the processor.

**The app will not close while recording.**
This is on purpose. Click **Stop and make summary** first so the last audio pieces are saved. Then close the window.

**The app was closed by force or the computer slept during class.**
Start a new recording next time and keep the laptop awake and plugged in. The partial audio file stays in the class folder, but the app has no automatic recovery button.

**Where are my old classes?**
Open `Documents/Class Notes`. Each class has its own folder with the original audio, transcript, and summary. Nothing is uploaded or deleted by the app.

---

## Privacy and network use

- Recording and transcription happen on this computer.
- The built-in summary runs on this computer.
- Audio is never sent to Gemini or Ollama. Only if you choose **Gemini** is the transcript text sent to Google.
- The first run downloads one Whisper model from Hugging Face. Setup downloads Electron, Python packages, and the speech model.
- There is no analytics or telemetry in this app.

---

## What was tested (and what was not)

This project was built and checked in a Linux cloud workspace without a sound card or a graphical desktop.

**Tested and passing**

- 19 automated Python tests:
  - built-in summary sections, topic order, definitions, exam and assignment notes, and questions
  - Markdown and plain-text output
  - speaker-turn grouping and timestamps
  - a 3-hour transcript fixture: summary stays in order and within topic and bullet limits
  - audio decoding in fixed 10-minute chunks from a generated WAV
  - Gemini and Ollama HTTP adapters against local mock servers, including the "no key" error and an unreachable Ollama server
- Real local speech-to-text:
  - downloaded a public 11-second speech clip (a normal WAV and a WebM/Opus copy)
  - transcribed it with Whisper `tiny` and `base` in this environment
  - wrote `summary.md`, `summary.txt`, `transcript.md`, `transcript.txt`, and the JSON files
- Main-process integration test (`tests/main-integration.cjs`) with a mocked Electron runtime and the real Python helper:
  - permission and loopback handlers, settings and key sealing, chunked recording files, path safety
  - start processing, live progress events, Whisper `base` on the included WebM/Opus clip, and summary files
- UI logic with a simulated desktop bridge and fake microphone/system streams:
  - home screen, settings save and key validation, permission error, start, level meter, stop and final-chunk flush, progress, fallback warning, done screen, open-file buttons, retry, and cancel

**Not tested here**

- Capturing real Zoom system audio on Windows, macOS, or Linux. This needs a real desktop with sound output and the Electron window running.
- The native Electron window and its visual layout. Electron could not start in this workspace because the Linux GUI libraries were not installed. UI logic was tested in a simulated page, not viewed on screen.
- A real 3-hour recording and real-time transcription time. Memory-safe 10-minute chunk decoding and a 3-hour summary fixture were tested instead.
- Real replies from Gemini or a real local Ollama model. The request and response handling were tested with mock servers; live services were not called.
- Real speaker separation inside Zoom audio. Only the microphone versus system-audio split is implemented.

Please do a short test recording first (join a Zoom test meeting or play a YouTube video with speech), check that **Sound detected** moves, stop it, and confirm the summary opens.

---

## For developers

Project layout:

```text
main.js                 Electron main process: capture permissions, recording files, Python helper
preload.js              Safe bridge between the window and the main process
renderer/               Desktop window HTML, CSS, and UI logic
python/process_class.py Audio decode, Whisper transcription, file writing
python/summarizer.py    Built-in summarizer and Markdown/text renderers
python/llm_summary.py   Optional Ollama and Gemini summary adapters
python/requirements.txt Python dependency
tests/                  Python unit tests, UI smoke test, optional integration test, fixtures
Install-* / Start-*     Setup and launch files for Windows, macOS, and Linux
```

Useful commands:

```bash
npm install                              # includes jsdom for the UI smoke test
npm run check                            # JavaScript syntax checks
npm run test:ui                          # simulated UI smoke test
python/.venv/bin/python -m unittest discover -s tests -v
node tests/main-integration.cjs          # optional: mocked Electron + real Whisper Base (downloads about 150 MB once)
```

Reprocess a saved recording from a terminal:

```bash
python/.venv/bin/python python/process_class.py \
  --audio "path/to/class-audio.webm" \
  --mic-audio "path/to/mic-audio.webm" \
  --out-dir "path/to/output-folder" \
  --title "Biology 101" \
  --model small
```

Run the helper with `--help` to see all options. On Windows, use `python\.venv\Scripts\python.exe` instead of `python/.venv/bin/python`, and put the command on one line in PowerShell.

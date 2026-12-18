#!/usr/bin/env python3
"""Transcribe a class recording locally and write a clean summary.

This helper is started by the Class Companion desktop app. It also works from
a terminal:

    python process_class.py --audio class-audio.webm --out-dir ./out \
        --title "Biology 101" --model small

It prints one JSON event per line on stdout so the app can show progress.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

CHUNK_SECONDS = 600  # 10 minutes. Keeps memory small for 3-hour recordings.
SAMPLE_RATE = 16000
MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]
SYSTEM_SPEAKER = "Teacher / class"
MIC_SPEAKER = "You (mic)"


def emit(**event) -> None:
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(message: str) -> None:
    sys.stderr.write(f"[process_class] {message}\n")
    sys.stderr.flush()


def format_duration(seconds: float) -> str:
    total = max(0, int(round(seconds or 0)))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours} hr {minutes} min"
    if minutes:
        return f"{minutes} min {secs} sec" if secs else f"{minutes} min"
    return f"{secs} sec"


def date_label(value: str | None) -> tuple[str, str]:
    """Return (readable local date, ISO file timestamp)."""
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00")) if value else datetime.now().astimezone()
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone()
    except Exception:
        parsed = datetime.now().astimezone()
    readable = f"{MONTHS[parsed.month - 1]} {parsed.day}, {parsed.year} at {parsed.hour:02d}:{parsed.minute:02d}"
    return readable, parsed.isoformat()


def clean_transcript_text(text: str) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    value = re.sub(
        r"[\[\(]\s*(?:music|applause|laughter|silence|inaudible|noise|cheering|sighs?|coughing|background noise)\s*[\]\)]",
        " ",
        value,
        flags=re.I,
    )
    value = re.sub(r"\s+", " ", value).strip()
    if not re.search(r"[A-Za-z0-9\u00C0-\uFFFF]", value):
        return ""
    return value


# ---------------------------------------------------------------------------
# Bounded-memory audio decoding
# ---------------------------------------------------------------------------

def iter_audio_chunks(path: Path, chunk_seconds: int = CHUNK_SECONDS, sample_rate: int = SAMPLE_RATE):
    """Yield (float32 mono samples, start_seconds) in fixed-size chunks.

    PyAV reads the WebM/Opus file produced by the app and resamples it to 16 kHz
    mono. Only one chunk is held in numpy memory at a time, so a 3-hour class
    never needs a single 3-hour numpy array.
    """
    try:
        import av
        import numpy as np
    except Exception as error:  # pragma: no cover - depends on installation
        raise RuntimeError(f"Audio decoding libraries are missing ({error}). Run the install script again.") from error

    target = int(chunk_seconds * sample_rate)
    container = None
    try:
        container = av.open(str(path))
        if not container.streams.audio:
            raise RuntimeError("This file has no audio track.")
        stream = container.streams.audio[0]
        try:
            resampler = av.AudioResampler(format="flt", layout="mono", rate=sample_rate)
        except Exception as error:
            raise RuntimeError(f"Could not prepare the audio decoder ({error}).") from error

        pending: list = []
        pending_len = 0
        emitted = 0

        def frames_from(result):
            if result is None:
                return []
            if isinstance(result, (list, tuple)):
                return [frame for frame in result if frame is not None]
            return [result]

        def add_frame(frame) -> None:
            nonlocal pending_len
            array = frame.to_ndarray()
            array = np.asarray(array, dtype=np.float32).reshape(-1)
            if array.size:
                pending.append(array)
                pending_len += int(array.size)

        for frame in container.decode(stream):
            for resampled in frames_from(resampler.resample(frame)):
                add_frame(resampled)
            while pending_len >= target:
                joined = np.concatenate(pending) if len(pending) > 1 else pending[0]
                offset = 0
                while joined.size - offset >= target:
                    chunk = joined[offset : offset + target].copy()
                    yield chunk, emitted / sample_rate
                    emitted += target
                    offset += target
                remainder = joined[offset:]
                pending = [remainder] if remainder.size else []
                pending_len = int(remainder.size)

        for resampled in frames_from(resampler.resample(None)):
            add_frame(resampled)
        if pending_len >= int(sample_rate * 0.2):
            joined = np.concatenate(pending) if len(pending) > 1 else pending[0]
            yield joined.astype(np.float32, copy=True), emitted / sample_rate
            emitted += int(joined.size)
    except RuntimeError:
        raise
    except Exception as error:
        raise RuntimeError(f"Could not read the recorded audio file ({error}).") from error
    finally:
        if container is not None:
            try:
                container.close()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Transcription
# ---------------------------------------------------------------------------

def load_model(model_name: str, models_dir: Path):
    try:
        from faster_whisper import WhisperModel
    except Exception as error:
        raise RuntimeError(
            "The local speech-to-text package is not installed. Run the install script again."
        ) from error

    models_dir.mkdir(parents=True, exist_ok=True)
    threads = max(1, min(8, os.cpu_count() or 4))
    common = {
        "device": "cpu",
        "cpu_threads": threads,
        "download_root": str(models_dir),
    }
    try:
        return WhisperModel(model_name, compute_type="int8", **common), threads
    except ValueError:
        # Some older CPUs do not support int8. Float32 is slower but works.
        return WhisperModel(model_name, compute_type="float32", **common), threads


def transcribe_source(
    model,
    path: Path,
    speaker: str,
    source_key: str,
    source_label: str,
    model_name: str,
    language: str,
    duration_ms: int,
    progress_start: float,
    progress_end: float,
) -> tuple[list[dict], str | None]:
    """Transcribe one audio file in 10-minute chunks and return timestamped segments."""
    try:
        import numpy as np  # noqa: F401
    except Exception as error:
        raise RuntimeError("numpy is missing. Run the install script again.") from error

    if not path.exists() or path.stat().st_size == 0:
        log(f"Skipping missing or empty audio: {path}")
        return [], None

    language_arg = None if (not language or language.lower() == "auto") else language.strip()
    detected_language: str | None = None
    known_duration = max(0.0, (duration_ms or 0) / 1000.0)
    estimated_chunks = max(1, math.ceil(known_duration / CHUNK_SECONDS)) if known_duration else 0
    segments_out: list[dict] = []
    part = 0
    started_wall = time.time()

    for audio_chunk, offset_seconds in iter_audio_chunks(path):
        part += 1
        offset_seconds = round(float(offset_seconds), 2)
        current_language = detected_language or language_arg
        try:
            segment_iter, info = model.transcribe(
                audio_chunk,
                language=current_language,
                beam_size=5,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 200},
                condition_on_previous_text=False,
                word_timestamps=False,
            )
            if detected_language is None and language_arg is None:
                detected_language = getattr(info, "language", None) or None
            chunk_count = 0
            for segment in segment_iter:
                text = clean_transcript_text(segment.text)
                if not text:
                    continue
                start = offset_seconds + max(0.0, float(segment.start))
                end = offset_seconds + max(float(segment.start), float(segment.end))
                segments_out.append(
                    {
                        "start": round(start, 2),
                        "end": round(end, 2),
                        "text": text,
                        "speaker": speaker,
                        "source": source_key,
                    }
                )
                chunk_count += 1
        except Exception as error:
            raise RuntimeError(f"Speech recognition failed on {source_label} (part {part}): {error}") from error

        chunk_end = offset_seconds + len(audio_chunk) / SAMPLE_RATE
        total_chunks = max(estimated_chunks, part, int(math.ceil(chunk_end / CHUNK_SECONDS)))
        fraction = min(1.0, part / max(1, total_chunks))
        percent = progress_start + (progress_end - progress_start) * fraction
        emit(
            type="progress",
            stage="transcribe",
            percent=round(percent, 1),
            message=f"Transcribing {source_label} (part {part} of {total_chunks})…",
            source=source_key,
        )
        log(
            f"{source_key} part {part}: {len(audio_chunk) / SAMPLE_RATE:.0f}s audio, "
            f"{chunk_count} text parts, {time.time() - started_wall:.0f}s elapsed"
        )

    if part == 0:
        log(f"No audio frames were decoded from {path}")
        return [], detected_language

    emit(
        type="progress",
        stage="transcribe",
        percent=round(progress_end, 1),
        message=f"Finished transcribing {source_label}.",
        source=source_key,
    )
    return segments_out, detected_language


# ---------------------------------------------------------------------------
# Main pipeline
# ---------------------------------------------------------------------------

def parse_args(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description="Transcribe class audio and write a clean summary.")
    parser.add_argument("--audio", help="Shortcut for --system-audio (useful from a terminal).")
    parser.add_argument("--system-audio", help="System / Zoom audio file (WebM or any format PyAV can read).")
    parser.add_argument("--mic-audio", help="Microphone audio file.")
    parser.add_argument("--system-duration-ms", type=int, default=0, help="Known system audio duration in milliseconds.")
    parser.add_argument("--mic-duration-ms", type=int, default=0, help="Known microphone duration in milliseconds.")
    parser.add_argument("--duration-ms", type=int, default=0, help="Known class duration in milliseconds.")
    parser.add_argument("--out-dir", required=True, help="Folder for the transcript and summary files.")
    parser.add_argument("--title", default="Zoom Class", help="Class title.")
    parser.add_argument("--model", default="small", help="Whisper model: tiny, base, small, medium, large-v3, turbo.")
    parser.add_argument("--language", default="auto", help="Language code such as en, hi, es, or auto.")
    parser.add_argument("--summary-engine", choices=["builtin", "ollama", "gemini"], default="builtin")
    parser.add_argument("--ollama-url", default="http://localhost:11434")
    parser.add_argument("--ollama-model", default="qwen2.5:3b")
    parser.add_argument("--gemini-model", default="gemini-2.5-flash")
    parser.add_argument("--started-at", default="", help="ISO date/time when the class recording started.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    system_audio = args.system_audio or args.audio
    mic_audio = args.mic_audio
    out_dir = Path(args.out_dir).expanduser().resolve()
    title = re.sub(r"\s+", " ", args.title or "Zoom Class").strip()[:100] or "Zoom Class"

    if not system_audio and not mic_audio:
        emit(type="error", message="No audio file was given.")
        return 2
    if system_audio and not Path(system_audio).exists():
        emit(type="error", message="The recorded class audio file was not found.")
        return 2

    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as error:
        emit(type="error", message=f"Could not write to the class folder ({error}).")
        return 2

    date_text, started_iso = date_label(args.started_at)
    known_duration = max(0.0, (args.duration_ms or max(args.system_duration_ms, args.mic_duration_ms) or 0) / 1000.0)
    models_dir = Path(os.environ.get("CLASS_COMPANION_MODELS") or (HERE / "models"))

    emit(
        type="progress",
        stage="model",
        percent=1,
        message=f"Loading the Whisper '{args.model}' speech model. The first run downloads it once and can take a few minutes.",
    )

    try:
        started_all = time.time()
        try:
            model, threads = load_model(args.model, models_dir)
        except Exception as error:
            detail = str(error)
            if re.search(r"connect|download|resolve|offline|timed? ?out|huggingface|network|name resolution|ssl|proxy", detail, re.I):
                raise RuntimeError(
                    "The Whisper speech model could not be downloaded. Check your internet connection, then try again."
                ) from error
            if re.search(r"not a valid model|invalid model|unsupported model", detail, re.I):
                raise RuntimeError(
                    f"The speech model '{args.model}' is not available. Choose Base, Small, or Medium in Settings."
                ) from error
            raise RuntimeError(f"Could not load the Whisper speech model: {detail}") from error
        log(f"Model '{args.model}' loaded with {threads} CPU threads in {time.time() - started_all:.1f}s")

        sources = []
        if system_audio:
            sources.append(
                {
                    "key": "system",
                    "path": Path(system_audio),
                    "speaker": SYSTEM_SPEAKER,
                    "label": "the Zoom / class audio",
                    "duration_ms": args.system_duration_ms or args.duration_ms,
                }
            )
        if mic_audio:
            sources.append(
                {
                    "key": "mic",
                    "path": Path(mic_audio),
                    "speaker": MIC_SPEAKER,
                    "label": "your microphone",
                    "duration_ms": args.mic_duration_ms or args.duration_ms,
                }
            )

        emit(type="progress", stage="transcribe", percent=4, message="Starting transcription…")
        all_segments: list[dict] = []
        detected_language: str | None = None
        span_start, span_end = 4.0, 73.0
        per_source = (span_end - span_start) / max(1, len(sources))
        for index, source in enumerate(sources):
            start_pct = span_start + index * per_source
            end_pct = start_pct + per_source
            source_segments, language = transcribe_source(
                model=model,
                path=source["path"],
                speaker=source["speaker"],
                source_key=source["key"],
                source_label=source["label"],
                model_name=args.model,
                language=args.language,
                duration_ms=source["duration_ms"],
                progress_start=start_pct,
                progress_end=end_pct,
            )
            all_segments.extend(source_segments)
            detected_language = detected_language or language
            log(f"{source['key']} finished: {len(source_segments)} segments")

        # Release the speech model before summary generation to keep memory low.
        del model

        all_segments.sort(key=lambda segment: (segment["start"], segment["end"]))
        if not all_segments:
            emit(
                type="error",
                message="No speech was found in the recording. Check that Zoom audio was playing through this computer's speakers or headphones, then try again.",
            )
            return 3

        actual_duration = max(known_duration, max(segment["end"] for segment in all_segments))
        duration_seconds = round(actual_duration, 2)
        duration_label = format_duration(duration_seconds)
        word_count = sum(len(re.findall(r"[^\W_]+", segment["text"], re.UNICODE)) for segment in all_segments)

        base_meta = {
            "title": title,
            "date_label": date_text,
            "duration_seconds": duration_seconds,
            "duration_label": duration_label,
            "whisper_model": args.model,
            "detected_language": detected_language or (args.language if args.language != "auto" else "unknown"),
            "word_count": word_count,
            "segment_count": len(all_segments),
            "started_at": started_iso,
            "generated_at": datetime.now().astimezone().isoformat(),
        }

        warnings: list[str] = []
        engine_used = "builtin"
        engine_label = "Built-in local summarizer (offline, no AI model)"
        summary = None

        if args.summary_engine in ("ollama", "gemini"):
            backend_name = "Ollama" if args.summary_engine == "ollama" else "Gemini"
            emit(
                type="progress",
                stage="summary",
                percent=78,
                message=f"Asking {backend_name} to write the summary…",
            )
            try:
                from llm_summary import LLMError, summarize_with_ai

                ai_settings = {
                    "summary_engine": args.summary_engine,
                    "ollama_url": args.ollama_url,
                    "ollama_model": args.ollama_model,
                    "gemini_model": args.gemini_model,
                    "gemini_key": os.environ.get("GEMINI_API_KEY", ""),
                }
                summary, ai_label = summarize_with_ai(all_segments, {**base_meta, "duration_label": duration_label}, ai_settings)
                engine_used = args.summary_engine
                engine_label = ai_label
            except Exception as error:
                # LLMError is expected. Other errors are also shown and then the
                # built-in summarizer takes over, so the student still gets notes.
                warning = f"{backend_name} was not available, so the built-in summary was used. {error}"
                warnings.append(warning)
                emit(type="warning", message=warning)
                summary = None

        if summary is None:
            emit(
                type="progress",
                stage="summary",
                percent=82,
                message="Finding the main topics, key points, exam notes, questions, and highlights…",
            )
            from summarizer import summarize_builtin

            summary = summarize_builtin(all_segments, base_meta)

        emit(type="progress", stage="write", percent=94, message="Writing the transcript and summary files…")

        meta = {
            **base_meta,
            "duration_label": duration_label,
            "engine_used": engine_used,
            "engine_label": engine_label,
            "warnings": warnings,
            "generated_label": datetime.now().astimezone().strftime("%B %d, %Y at %H:%M"),
        }
        if not meta.get("date_label"):
            meta["date_label"] = date_text

        from summarizer import render_markdown, render_text, render_transcript_markdown, render_transcript_text

        summary_md = render_markdown(summary, meta)
        summary_txt = render_text(summary, meta)
        transcript_md = render_transcript_markdown(all_segments, meta)
        transcript_txt = render_transcript_text(all_segments, meta)

        files = {
            "summary_md": out_dir / "summary.md",
            "summary_txt": out_dir / "summary.txt",
            "transcript_md": out_dir / "transcript.md",
            "transcript_txt": out_dir / "transcript.txt",
            "transcript_json": out_dir / "transcript.json",
            "summary_json": out_dir / "summary.json",
        }
        files["summary_md"].write_text(summary_md, encoding="utf-8")
        files["summary_txt"].write_text(summary_txt, encoding="utf-8")
        files["transcript_md"].write_text(transcript_md, encoding="utf-8")
        files["transcript_txt"].write_text(transcript_txt, encoding="utf-8")
        files["transcript_json"].write_text(
            json.dumps({"meta": meta, "segments": all_segments}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        files["summary_json"].write_text(
            json.dumps({"meta": meta, "summary": summary}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        emit(type="progress", stage="write", percent=100, message="Summary is ready.")
        emit(
            type="done",
            dir=str(out_dir),
            title=title,
            duration_seconds=duration_seconds,
            duration_label=duration_label,
            engine_used=engine_used,
            engine_label=engine_label,
            warnings=warnings,
            transcript_segments=len(all_segments),
            summary_txt=str(files["summary_txt"]),
            summary_md=str(files["summary_md"]),
            transcript_txt=str(files["transcript_txt"]),
            transcript_md=str(files["transcript_md"]),
            elapsed_seconds=round(time.time() - started_all, 1),
        )
        return 0
    except Exception as error:
        log(traceback.format_exc())
        message = str(error) or "The local speech helper stopped unexpectedly."
        if "faster-whisper" in message or "speech-to-text package" in message:
            message = "The local speech-to-text package is not installed. Run the install script again."
        elif "Could not download" in message or "ConnectionError" in message or "offline" in message.lower():
            message = "The Whisper speech model could not be downloaded. Check your internet connection, then try again."
        emit(type="error", message=message)
        return 1


if __name__ == "__main__":
    sys.exit(main())

"""Offline tests for the summarizer, transcript formatting, and AI adapters."""

from __future__ import annotations

import json
import math
import sys
import tempfile
import threading
import time
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
PYTHON_DIR = ROOT / "python"
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import llm_summary  # noqa: E402
from process_class import iter_audio_chunks  # noqa: E402
from summarizer import (  # noqa: E402
    build_turns,
    normalize_ai_summary,
    render_markdown,
    render_text,
    render_transcript_markdown,
    render_transcript_text,
    summarize_builtin,
)

FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "sample_segments.json").read_text(encoding="utf-8"))


def sample_meta(**overrides):
    meta = {
        "title": "Biology 101 – Cell Division",
        "date_label": "December 18, 2026 at 09:00",
        "duration_seconds": 635,
        "duration_label": "10 min 35 sec",
        "whisper_model": "small",
        "engine_label": "Built-in local summarizer (offline, no AI model)",
        "generated_label": "December 18, 2026 at 09:15",
    }
    meta.update(overrides)
    return meta


class BuiltinSummaryTests(unittest.TestCase):
    def setUp(self):
        self.summary = summarize_builtin(FIXTURE, {"duration_seconds": 635, "title": sample_meta()["title"]})

    def test_has_every_required_section(self):
        for key in ("overview", "topics", "key_points", "definitions", "exam_notes", "questions", "highlights"):
            self.assertIn(key, self.summary)
        self.assertTrue(self.summary["overview"].startswith("This 10 min 35 sec class covered"))
        self.assertGreaterEqual(len(self.summary["key_points"]), 5)
        self.assertGreaterEqual(len(self.summary["highlights"]), 3)

    def test_topics_are_in_class_order(self):
        titles = [topic["title"] for topic in self.summary["topics"]]
        self.assertEqual(titles[:2], ["Cell Division", "Meiosis"])
        timestamps = [topic["timestamp"] for topic in self.summary["topics"]]
        self.assertEqual(timestamps[0], "00:00")
        self.assertLess(timestamps[0], timestamps[1])
        for topic in self.summary["topics"]:
            self.assertTrue(topic["detail"])

    def test_definitions_are_extracted_and_false_positive_is_removed(self):
        terms = [entry["term"] for entry in self.summary["definitions"]]
        self.assertIn("Mitosis", terms)
        self.assertIn("Meiosis", terms)
        self.assertIn("Interphase", terms)
        self.assertIn("Cytokinesis", terms)
        self.assertNotIn("First topic", terms)
        for entry in self.summary["definitions"]:
            self.assertTrue(entry["definition"])
            self.assertRegex(entry["timestamp"], r"^\d{2}:\d{2}$")

    def test_exam_and_assignment_details_are_complete(self):
        notes = self.summary["exam_notes"]
        joined = " ".join(note["text"] for note in notes)
        self.assertIn("order of the four phases of mitosis", joined)
        self.assertIn("next Friday", joined)
        self.assertIn("worksheet on mitosis and meiosis", joined)
        self.assertIn("Wednesday at midnight", joined)
        types = {note["type"] for note in notes}
        self.assertIn("Exam / quiz", types)
        self.assertIn("Assignment", types)

    def test_questions_skip_filler_and_topic_headings(self):
        questions = [entry["text"] for entry in self.summary["questions"]]
        self.assertIn("Does every cell in the body have the same number of chromosomes?", questions)
        self.assertIn("What are the four phases of mitosis?", questions)
        self.assertNotIn("Can you hear me okay?", questions)
        self.assertFalse(any(text.startswith("Next topic:") for text in questions))
        speakers = {entry.get("speaker") for entry in self.summary["questions"]}
        self.assertEqual(speakers, {"You (mic)", "Teacher / class"})

    def test_key_points_and_highlights_are_clean_timestamps(self):
        for item in self.summary["key_points"] + self.summary["highlights"]:
            self.assertRegex(item["timestamp"], r"^\d{2}:\d{2}$")
            self.assertFalse(item["text"].endswith("?"))
        key_texts = [item["text"] for item in self.summary["key_points"]]
        self.assertFalse(any(text.startswith("Remember that") for text in key_texts))
        self.assertIn("DNA replication happens during the S phase of interphase.", key_texts)
        starts = [int(item["timestamp"].split(":")[0]) * 60 + int(item["timestamp"].split(":")[1]) for item in self.summary["key_points"]]
        self.assertEqual(starts, sorted(starts), "Key points should read in class order")

    def test_markdown_and_text_renderers(self):
        meta = sample_meta()
        markdown = render_markdown(self.summary, meta)
        text = render_text(self.summary, meta)
        for heading in (
            "## Overview",
            "## Main Topics (in order)",
            "## Key Points and Definitions",
            "## Exam and Assignment Notes",
            "## Questions Asked",
            "## Highlights",
        ):
            self.assertIn(heading, markdown)
        self.assertIn("# Class Summary: Biology 101 – Cell Division", markdown)
        self.assertIn("**Mitosis** — ", markdown)
        self.assertIn("1. **Cell Division** (00:00)", markdown)
        self.assertNotIn("**", text)
        self.assertIn("CLASS SUMMARY: BIOLOGY 101 – CELL DIVISION", text)
        self.assertIn("EXAM AND ASSIGNMENT NOTES", text)
        self.assertIn("Wed", text)  # "Wednesday" survives render trimming
        self.assertIn("Mitosis: The process where the nucleus divides", text)

    def test_short_single_sentence_recording_still_has_points(self):
        segments = [
            {
                "start": 0,
                "end": 11,
                "speaker": "Teacher / class",
                "text": "And so my fellow Americans ask not what your country can do for you, ask what you can do for your country.",
            }
        ]
        summary = summarize_builtin(segments, {"duration_seconds": 11})
        self.assertEqual(len(summary["topics"]), 1)
        self.assertEqual(len(summary["key_points"]), 1)
        self.assertEqual(len(summary["highlights"]), 1)
        self.assertIn("fellow Americans", summary["key_points"][0]["text"])

    def test_empty_transcript_is_handled(self):
        summary = summarize_builtin([], {"duration_seconds": 0})
        self.assertIn("No speech", summary["overview"])
        self.assertEqual(summary["topics"], [])
        self.assertEqual(summary["highlights"], [])

    def test_three_hour_transcript_scales_and_stays_ordered(self):
        segments = []
        span = 635
        for repeat in range(18):
            offset = repeat * span
            for segment in FIXTURE:
                segments.append({**segment, "start": segment["start"] + offset, "end": segment["end"] + offset})
        duration = max(segment["end"] for segment in segments)
        self.assertGreater(duration, 3 * 60 * 60)
        started = time.perf_counter()
        summary = summarize_builtin(segments, {"duration_seconds": duration, "title": "Long Class"})
        elapsed = time.perf_counter() - started
        self.assertLess(elapsed, 5.0)
        self.assertLessEqual(len(summary["topics"]), 10)
        self.assertGreaterEqual(len(summary["topics"]), 8)
        self.assertLessEqual(len(summary["key_points"]), 8)
        self.assertLessEqual(len(summary["highlights"]), 6)
        self.assertLessEqual(len(summary["definitions"]), 8)
        self.assertIn("3 hr", summary["overview"])
        markdown = render_markdown(summary, sample_meta(title="Long Class", duration_seconds=duration))
        self.assertIn("## Highlights", markdown)


class TranscriptTests(unittest.TestCase):
    def test_turns_merge_same_speaker_and_keep_timestamps(self):
        turns = build_turns(
            [
                {"start": 0, "end": 3, "speaker": "Teacher / class", "text": "First part."},
                {"start": 4, "end": 7, "speaker": "Teacher / class", "text": "Second part."},
                {"start": 8, "end": 10, "speaker": "You (mic)", "text": "My question?"},
                {"start": 20, "end": 23, "speaker": "Teacher / class", "text": "A later answer."},
            ]
        )
        self.assertEqual(len(turns), 3)
        self.assertEqual(turns[0]["text"], "First part. Second part.")
        self.assertEqual(turns[1]["speaker"], "You (mic)")
        md = render_transcript_markdown(turns, sample_meta())
        txt = render_transcript_text(turns, sample_meta())
        self.assertIn("**[00:00] Teacher / class:** First part. Second part.", md)
        self.assertIn("**[00:08] You (mic):** My question?", md)
        self.assertIn("[00:20] Teacher / class: A later answer.", txt)

    def test_long_same_speaker_turns_are_split_by_gap(self):
        turns = build_turns(
            [
                {"start": 0, "end": 5, "speaker": "Teacher / class", "text": "One."},
                {"start": 30, "end": 35, "speaker": "Teacher / class", "text": "Two."},
            ]
        )
        self.assertEqual(len(turns), 2)


class AudioChunkTests(unittest.TestCase):
    def test_wav_is_decoded_in_bounded_chunks_with_offsets(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tone.wav"
            rate = 16000
            with wave.open(str(path), "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(rate)
                frames = bytearray()
                for index in range(rate * 3):
                    frames += int(12000 * math.sin(2 * math.pi * 440 * index / rate)).to_bytes(2, "little", signed=True)
                wav.writeframes(bytes(frames))
            chunks = list(iter_audio_chunks(path, chunk_seconds=1, sample_rate=rate))
        self.assertEqual(len(chunks), 3)
        self.assertEqual([round(start, 3) for _audio, start in chunks], [0.0, 1.0, 2.0])
        for audio, _start in chunks:
            self.assertEqual(audio.dtype.name, "float32")
            self.assertEqual(audio.size, rate)
            self.assertLessEqual(float(abs(audio).max()), 1.0)
            self.assertGreater(float(abs(audio).max()), 0.1)


class AiAdapterTests(unittest.TestCase):
    def test_normalize_ai_summary_accepts_strings_and_objects(self):
        raw = {
            "overview": "  A clear overview. ",
            "topics": [{"title": "Cell cycle", "timestamp": "5:30", "detail": "How cells divide."}, "Mitosis"],
            "key_points": [{"text": "Cells copy DNA.", "timestamp": "[00:10:05]"}],
            "definitions": [{"term": "Mitosis", "definition": "Division of the nucleus.", "timestamp": "00:12"}],
            "exam_notes": [{"text": "Mitosis will be on the test.", "type": "Exam", "timestamp": "01:02:03"}],
            "questions": [{"text": "Why do cells divide?", "timestamp": "02:00", "speaker": "You (mic)"}],
            "highlights": ["[00:30] Cells grow before they divide."],
        }
        normalized = normalize_ai_summary(raw)
        self.assertEqual(normalized["overview"], "A clear overview.")
        self.assertEqual(normalized["topics"][0]["timestamp"], "05:30")
        self.assertEqual(normalized["key_points"][0]["timestamp"], "00:10:05")
        self.assertEqual(normalized["exam_notes"][0]["timestamp"], "01:02:03")
        self.assertEqual(normalized["highlights"][0]["text"], "Cells grow before they divide.")
        markdown = render_markdown(normalized, sample_meta(engine_label="Google Gemini (test)"))
        self.assertIn("Google Gemini (test)", markdown)
        self.assertIn("**Mitosis** — Division of the nucleus.", markdown)

    def test_normalize_ai_summary_rejects_non_object(self):
        with self.assertRaises(ValueError):
            normalize_ai_summary(["not", "an", "object"])

    def test_gemini_request_and_response(self):
        fake = {
            "overview": "Gemini overview of the class.",
            "topics": [{"title": "Cell Division", "timestamp": "00:00", "detail": "How cells divide."}],
            "key_points": [{"text": "DNA is copied before division.", "timestamp": "01:10"}],
            "definitions": [{"term": "Mitosis", "definition": "Division of the nucleus.", "timestamp": "02:50"}],
            "exam_notes": [{"text": "Know the four phases for the test on Friday.", "type": "Exam / quiz", "timestamp": "04:25"}],
            "questions": [{"text": "Why do cells divide?", "timestamp": "08:00", "speaker": "Teacher / class"}],
            "highlights": [{"text": "Cells copy DNA before they divide.", "timestamp": "01:10"}],
        }

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length))
                self.server.requests.append({"path": self.path, "headers": dict(self.headers), "body": body})
                payload = {"candidates": [{"content": {"parts": [{"text": json.dumps(fake)}]}}]}
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, *_args):
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.requests = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with mock.patch.object(llm_summary, "GEMINI_ENDPOINT", f"http://127.0.0.1:{server.server_port}/v1beta/models/{{model}}:generateContent"):
                summary, label = llm_summary.summarize_with_ai(
                    FIXTURE,
                    {"title": "Biology 101", "duration_label": "10 min 35 sec"},
                    {"summary_engine": "gemini", "gemini_key": "test-key-123", "gemini_model": "gemini-2.5-flash"},
                )
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(len(server.requests), 1)
        request = server.requests[0]
        self.assertTrue(request["path"].endswith("/models/gemini-2.5-flash:generateContent"))
        self.assertEqual(request["headers"].get("x-goog-api-key") or request["headers"].get("X-Goog-Api-Key"), "test-key-123")
        self.assertIn("responseMimeType", request["body"]["generationConfig"])
        self.assertIn("TRANSCRIPT", request["body"]["contents"][0]["parts"][0]["text"])
        self.assertIn("Google Gemini", label)
        self.assertIn("gemini-2.5-flash", label)
        self.assertEqual(summary["overview"], "Gemini overview of the class.")
        self.assertEqual(summary["exam_notes"][0]["text"], "Know the four phases for the test on Friday.")

    def test_gemini_without_key_fails_clearly(self):
        with self.assertRaises(llm_summary.LLMError) as context:
            llm_summary.summarize_with_ai(
                FIXTURE,
                {"title": "Biology 101", "duration_label": "10 min"},
                {"summary_engine": "gemini", "gemini_key": "", "gemini_model": "gemini-2.5-flash"},
            )
        self.assertIn("No Gemini API key", str(context.exception))

    def test_ollama_map_reduce_merges_parts_and_keeps_exam_notes(self):
        segments = []
        for repeat in range(5):
            offset = repeat * 640
            for segment in FIXTURE:
                segments.append({**segment, "start": segment["start"] + offset, "end": segment["end"] + offset})

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length))
                user = body["messages"][1]["content"]
                self.server.calls.append({"path": self.path, "user": user, "options": body.get("options", {})})
                if "TRANSCRIPT PART" in user:
                    content = {
                        "overview": "Part overview.",
                        "topics": [{"title": "Cell Division", "timestamp": "00:00", "detail": "Cells divide."}],
                        "key_points": [{"text": "Cells copy DNA before dividing.", "timestamp": "01:10"}],
                        "definitions": [{"term": "Mitosis", "definition": "Division of the nucleus.", "timestamp": "02:50"}],
                        "exam_notes": [{"text": "The four phases will be on the test on Friday.", "type": "Exam / quiz", "timestamp": "04:25"}],
                        "questions": [{"text": "Why do cells divide?", "timestamp": "08:00", "speaker": "Teacher / class"}],
                        "highlights": [{"text": "Cells copy DNA before dividing.", "timestamp": "01:10"}],
                    }
                elif "Merge these notes from consecutive parts" in user:
                    content = {
                        "overview": "Final merged overview of the whole class.",
                        "topics": [{"title": "Cell Division", "timestamp": "00:00", "detail": "How cells grow and divide."}],
                        "key_points": [{"text": "Cells copy DNA before dividing.", "timestamp": "01:10"}],
                        "definitions": [{"term": "Mitosis", "definition": "Division of the nucleus.", "timestamp": "02:50"}],
                        "exam_notes": [{"text": "The four phases will be on the test on Friday.", "type": "Exam / quiz", "timestamp": "04:25"}],
                        "questions": [{"text": "Why do cells divide?", "timestamp": "08:00", "speaker": "Teacher / class"}],
                        "highlights": [{"text": "Cells copy DNA before dividing.", "timestamp": "01:10"}],
                    }
                else:
                    content = {
                        "overview": "Intermediate merged notes.",
                        "topics": [{"title": "Cell Division", "timestamp": "00:00", "detail": "Cells divide."}],
                        "key_points": [{"text": "Cells copy DNA before dividing.", "timestamp": "01:10"}],
                        "definitions": [],
                        "exam_notes": [{"text": "The four phases will be on the test on Friday.", "type": "Exam / quiz", "timestamp": "04:25"}],
                        "questions": [],
                        "highlights": [],
                    }
                payload = {"message": {"role": "assistant", "content": json.dumps(content)}}
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, *_args):
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.calls = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            summary, label = llm_summary.summarize_with_ai(
                segments,
                {"title": "Biology 101", "duration_label": "53 min"},
                {
                    "summary_engine": "ollama",
                    "ollama_url": f"http://127.0.0.1:{server.server_port}",
                    "ollama_model": "qwen2.5:3b",
                },
            )
        finally:
            server.shutdown()
            server.server_close()
        self.assertGreaterEqual(len(server.calls), 3, "Expected at least two map calls and one final merge call")
        self.assertTrue(all(call["path"] == "/api/chat" for call in server.calls))
        self.assertTrue(any("TRANSCRIPT PART" in call["user"] for call in server.calls))
        self.assertTrue(any("Merge these notes from consecutive parts" in call["user"] for call in server.calls))
        self.assertEqual(server.calls[0]["options"].get("num_ctx"), 8192)
        self.assertEqual(summary["overview"], "Final merged overview of the whole class.")
        self.assertIn("Friday", summary["exam_notes"][0]["text"])
        self.assertIn("Ollama", label)
        self.assertIn("qwen2.5:3b", label)

    def test_ollama_unreachable_gives_a_helpful_error(self):
        with self.assertRaises(llm_summary.LLMError) as context:
            llm_summary.summarize_with_ai(
                FIXTURE[:3],
                {"title": "Test", "duration_label": "1 min"},
                {"summary_engine": "ollama", "ollama_url": "http://127.0.0.1:9", "ollama_model": "qwen2.5:3b"},
            )
        self.assertIn("Ollama", str(context.exception))


if __name__ == "__main__":
    unittest.main()

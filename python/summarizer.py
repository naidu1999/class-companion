"""Local, no-key summarizer for Class Companion.

The built-in summarizer is extractive: it chooses the most useful sentences
from the transcript and groups them into a clear, predictable structure. It
does not use a language model and it does not need an internet connection.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from typing import Any, Iterable


# ---------------------------------------------------------------------------
# Text helpers
# ---------------------------------------------------------------------------

STOPWORDS = set(
    """
    a about above after again against all am an and any are aren't as at be because been before
    being below between both but by can can't cannot could couldn't did didn't do does doesn't
    doing don't down during each few for from further had hadn't has hasn't have haven't having
    he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm
    i've if in into is isn't it it's its itself let's me more most mustn't my myself no nor not
    of off on once only or other ought our ours ourselves out over own same shan't she she'd
    she'll she's should shouldn't so some such than that that's the their theirs them themselves
    then there there's these they they'd they'll they're they've this those through to too under
    until up very was wasn't we we'd we'll we're we've were weren't what what's when when's where
    where's which while who who's whom why why's with won't would wouldn't you you'd you'll you're
    you've your yours yourself yourselves okay ok um umm uh uhh hmm yeah yes right just really
    actually basically literally like well now going gonna wanna gotta got get know think say
    said see look want need make made thing things lot lots kind sort maybe probably course today
    class lecture everyone everybody guys guy bit put come coming goes went one two also
    """.split()
)

GENERIC_TOPIC_WORDS = {
    "class", "lecture", "lesson", "today", "question", "questions", "example", "examples",
    "minute", "minutes", "okay", "yes", "right", "thing", "things", "lot", "way", "part",
    "going", "talk", "talking", "discuss", "cover", "look", "understand", "remember",
    "important", "chapter", "module", "section", "video", "slide", "slides", "screen",
    "homework", "everyone", "student", "students", "teacher", "professor", "people", "time",
}

FILLER_PREFIX_RE = re.compile(
    r"^(?:(?:so+|okay|ok|um+|uh+|uhh+|hmm+|yeah|yes|right|well|now|and|but|like|anyway|"
    r"alright|all right|great|good|sure|exactly|actually|basically)[\s,]+)+",
    re.I,
)

TERMINAL_RE = re.compile(r"[.!?。！？][\"'”’)\]]*\s*$")
WORD_RE = re.compile(r"[^\W_]+(?:['’\-][^\W_]+)*", re.UNICODE)

TOPIC_CUE_RE = re.compile(
    r"\b(next topic|next section|next part|next chapter|move on|moving on|let'?s move|"
    r"let'?s turn|turn(?:ing)? to|switch(?:ing)? to|another topic|another (?:important )?idea|"
    r"new topic|today we|today'?s topic|today'?s class|in this (?:class|lecture|lesson|section)|"
    r"we'?ll (?:now )?(?:talk about|discuss|cover|look at|start|begin|focus on)|"
    r"we will (?:now )?(?:talk about|discuss|cover|look at|start|begin|focus on)|"
    r"let'?s (?:now )?(?:talk about|discuss|cover|look at|start with|begin with|begin|start)|"
    r"i want to (?:talk about|discuss|cover)|our topic|the topic (?:is|for today)|"
    r"chapter \d+|module \d+|unit \d+|first,? we|second,? we|third,? we|finally,? we|"
    r"now let'?s|so let'?s|the next thing|the last thing|one more (?:thing|topic)|"
    r"before we (?:move on|finish|wrap up))\b",
    re.I,
)

TOPIC_PHRASE_RE = re.compile(
    r"\b(?:talk about|talking about|discuss|discussing|cover|covering|look at|looking at|"
    r"focus on|focusing on|learn about|start with|begin with|turn to|move on to|"
    r"topic is|topic for today is|section on|chapter on)\s+(.+)$",
    re.I,
)

IMPORTANT_CUE_RE = re.compile(
    r"\b(important|key (?:idea|point|thing|term|concept)|remember|note that|main (?:idea|point|thing)|"
    r"the point is|critical|essential|crucial|don'?t forget|most important|takeaway|"
    r"in summary|to summarize|in conclusion|the reason|therefore|as a result|this means|"
    r"which means|the goal|the purpose|the advantage|the disadvantage|the difference|"
    r"the problem|the solution|the rule|the law|the formula|the definition|most common|"
    r"always|never|must|should|powerhouse|leads to|causes|results in)\b",
    re.I,
)

DEFINITION_CUE_RE = re.compile(
    r"\b(is|are)\s+(?:defined as|called|known as|referred to as|described as|named)\b|"
    r"\b(refers to|means that|means|stands for|is when|is where|are when|are where|"
    r"occurs when|consists of|is made of|is made up of|is a type of|is a kind of|"
    r"is the process|is the study|is the set|is the ability|is the tendency)\b",
    re.I,
)

EXAM_RE = re.compile(
    r"\b(?:final exam|midterm exam|mid-?term|unit exam|unit test|pop quiz|surprise quiz|"
    r"exam|exams|quiz|quizzes|test|tests|assignment|assignments|homework|due date|due by|due on|"
    r"deadline|submit|submission|hand in|turn in|will be on the (?:exam|test|quiz)|"
    r"will be on our (?:exam|test|quiz)|will appear on the (?:exam|test|quiz)|"
    r"on the (?:exam|test|quiz)|study guide|grading policy|grade breakdown|"
    r"worth \d+ ?(?:%|percent|points?)|extra credit)\b",
    re.I,
)
ASSIGNMENT_RE = re.compile(
    r"\b(assignment|assignments|homework|due date|due by|due on|deadline|submit|submission|"
    r"hand in|turn in|project|paper|essay|lab report|worksheet|problem set|reading|extra credit)\b",
    re.I,
)

FILLER_QUESTION_RE = re.compile(
    r"^(right|okay|ok|yeah|yes|huh|what|sorry|pardon|ready|alright|all right)"
    r"(?:\s+(?:right|then|now|everyone|guys))?$|"
    r"\b(can you hear me|can you see my screen|can everyone see|does that make sense|"
    r"are there any questions|any questions|make sense|you got it|got it|am i audible|"
    r"can you guys see|is my screen visible|is this visible|are we good)\b",
    re.I,
)

LOW_VALUE_RE = re.compile(
    r"^(?:can you hear me|can you see my screen|can everyone see|am i audible|"
    r"let me (?:share|show) my screen|let me share|i'?m going to share|"
    r"we'?ll get started|let'?s get started|hello everyone|hi everyone|good morning|"
    r"good afternoon|good evening|welcome (?:back|to)|take care|have a good|see you next|"
    r"thanks? (?:for|everyone)|thank you (?:for|everyone)|does that make sense)",
    re.I,
)


def format_timestamp(seconds: float | int | None) -> str:
    total = max(0, int(round(float(seconds or 0))))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def format_duration(seconds: float | int | None) -> str:
    total = max(0, int(round(float(seconds or 0))))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    parts: list[str] = []
    if hours:
        parts.append(f"{hours} hr")
    if minutes:
        parts.append(f"{minutes} min")
    if secs or not parts:
        parts.append(f"{secs} sec")
    return " ".join(parts)


def _collapse(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _tokenize(text: str) -> list[str]:
    tokens = [token.lower() for token in WORD_RE.findall(text)]
    return [token for token in tokens if len(token) > 1 and token not in STOPWORDS and not token.isdigit()]


def _is_question(text: str) -> bool:
    return text.rstrip().endswith(("?", "？"))


def _word_count(text: str) -> int:
    return len(WORD_RE.findall(text))


def _ends_sentence(text: str) -> bool:
    return bool(TERMINAL_RE.search(text.strip()))


def _split_sentences(text: str) -> list[str]:
    text = _collapse(text)
    if not text:
        return []
    protected = text
    abbreviations = re.compile(
        r"\b(?:e\.g\.|i\.e\.|etc\.|vs\.|Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|Sr\.|Jr\.|St\.|Fig\.|Eq\.|No\.|approx\.)",
        re.I,
    )
    protected = abbreviations.sub(lambda m: m.group(0).replace(".", "\u2024"), protected)
    parts = re.split(r"(?<=[.!?])\s+|(?<=[。！？])\s*", protected)
    return [part.replace("\u2024", ".").strip() for part in parts if part.replace("\u2024", ".").strip()]


def tidy_sentence(text: str, max_words: int | None = None) -> str:
    value = _collapse(text)
    value = re.sub(r"^(?:and\s+)?(?:also\s+)?(?:remember|note) that\s+", "", value, flags=re.I)
    value = FILLER_PREFIX_RE.sub("", value).strip()
    if not value:
        return ""
    value = value[0].upper() + value[1:]
    if max_words:
        words = value.split()
        if len(words) > max_words:
            return " ".join(words[:max_words]).rstrip(",;:") + "…"
    if not _ends_sentence(value):
        value += "."
    return value


def _smart_title(text: str) -> str:
    small = {"a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or", "the", "to", "vs", "with"}
    words = _collapse(text).split()
    result = []
    for index, word in enumerate(words):
        if word.isupper() and len(word) > 1:
            result.append(word)
        elif index > 0 and word.lower() in small:
            result.append(word.lower())
        else:
            result.append(word[:1].upper() + word[1:])
    return " ".join(result)


def _join_words(words: list[str]) -> str:
    if not words:
        return ""
    if len(words) == 1:
        return words[0]
    if len(words) == 2:
        return f"{words[0]} and {words[1]}"
    return ", ".join(words[:-1]) + f", and {words[-1]}"


def _normalize_space(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


# ---------------------------------------------------------------------------
# Turns and sentences
# ---------------------------------------------------------------------------

def build_turns(raw_segments: Iterable[dict[str, Any]], max_gap: float = 4.0, max_chars: int = 900, max_span: float = 120.0) -> list[dict[str, Any]]:
    """Group consecutive pieces from the same source into readable turns."""
    segments = sorted(
        (seg for seg in raw_segments if _collapse(seg.get("text"))),
        key=lambda seg: (float(seg.get("start", 0)), float(seg.get("end", 0))),
    )
    turns: list[dict[str, Any]] = []
    for seg in segments:
        start = float(seg.get("start", 0))
        end = max(start, float(seg.get("end", start)))
        text = _collapse(seg.get("text"))
        speaker = str(seg.get("speaker") or "Class")
        if turns:
            last = turns[-1]
            if (
                last["speaker"] == speaker
                and start - last["end"] <= max_gap
                and len(last["text"]) + len(text) + 1 <= max_chars
                and end - last["start"] <= max_span
            ):
                last["text"] = last["text"] + " " + text
                last["end"] = max(last["end"], end)
                continue
        turns.append({"start": start, "end": end, "text": text, "speaker": speaker})
    return turns


def _merge_fragments(raw_segments: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    segments = sorted(
        (seg for seg in raw_segments if _collapse(seg.get("text"))),
        key=lambda seg: (float(seg.get("start", 0)), float(seg.get("end", 0))),
    )
    merged: list[dict[str, Any]] = []
    for seg in segments:
        start = float(seg.get("start", 0))
        end = max(start, float(seg.get("end", start)))
        text = _collapse(seg.get("text"))
        speaker = str(seg.get("speaker") or "Class")
        if merged:
            last = merged[-1]
            gap = start - last["end"]
            if last["speaker"] == speaker and len(last["text"]) + len(text) + 1 <= 420:
                previous_open = not _ends_sentence(last["text"])
                if (previous_open and gap <= 2.0) or gap <= 0.7:
                    last["text"] = last["text"] + " " + text
                    last["end"] = max(last["end"], end)
                    continue
        merged.append({"start": start, "end": end, "text": text, "speaker": speaker})
    return merged


def build_sentences(raw_segments: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    sentences: list[dict[str, Any]] = []
    for seg_index, seg in enumerate(_merge_fragments(raw_segments)):
        parts = _split_sentences(seg["text"])
        if not parts:
            continue
        total_chars = sum(len(part) for part in parts) or 1
        offset = 0
        span = max(0.0, seg["end"] - seg["start"])
        for part in parts:
            text = _collapse(part)
            if not text:
                continue
            fraction = offset / total_chars
            start = seg["start"] + span * fraction
            end_fraction = (offset + len(part)) / total_chars
            end = seg["start"] + span * end_fraction
            sentences.append(
                {
                    "text": text,
                    "start": start,
                    "end": max(start, end),
                    "speaker": seg["speaker"],
                    "seg_index": seg_index,
                }
            )
            offset += len(part) + 1
    return sentences


# ---------------------------------------------------------------------------
# Topic extraction
# ---------------------------------------------------------------------------

def _topic_heading_from_cue(text: str) -> str | None:
    value = _collapse(text)
    if _is_question(value):
        return None
    if _word_count(value) > 30:
        return None
    if not TOPIC_CUE_RE.search(value):
        return None
    phrase_match = TOPIC_PHRASE_RE.search(value)
    if phrase_match:
        phrase = phrase_match.group(1).strip(" .,:;-")
        phrase = re.split(r"[.!?;:]", phrase)[0].strip()
        # "cell division and why it matters" -> "cell division"; keep the
        # short topic name, not the whole introductory sentence.
        phrase = re.split(r"\s+(?:and\s+)?(?:why|how)\b", phrase, maxsplit=1)[0].strip(" .,:;-")
        words = phrase.split()
        if words and len(words) <= 10:
            return _smart_title(" ".join(words))
    cleaned = FILLER_PREFIX_RE.sub("", value).strip()
    cleaned = re.sub(
        r"^(?:today,?\s+|now,?\s+|so,?\s+|and,?\s+)?(?:we(?:'re| are)?\s+(?:going to|gonna)?\s*)?"
        r"(?:first|second|third|finally|next),?\s*(?:we(?:'ll| will)?\s*)?",
        "",
        cleaned,
        flags=re.I,
    )
    cleaned = re.sub(r"^(?:today'?s\s+)?(?:class|lecture|lesson|topic)\s+(?:is\s+)?(?:about|on)?\s*", "", cleaned, flags=re.I)
    cleaned = cleaned.strip(" .,:;-")
    if not cleaned:
        return None
    words = cleaned.split()
    if len(words) > 13:
        cleaned = " ".join(words[:13]).rstrip(",;:-") + "…"
    elif words:
        cleaned = " ".join(words)
    return _smart_title(cleaned) if len(cleaned) <= 52 and len(words) >= 2 else None


def _simple_stem(word: str) -> str:
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return word


def _keyword_title(block_sentences: list[dict[str, Any]], idf: dict[str, float]) -> str:
    counts: Counter[str] = Counter()
    first_pos: dict[str, int] = {}
    for index, sentence in enumerate(block_sentences):
        for token in _tokenize(sentence["text"]):
            if token in GENERIC_TOPIC_WORDS or len(token) < 3:
                continue
            counts[token] += 1
            first_pos.setdefault(token, index)
    scored = sorted(
        counts.items(),
        key=lambda item: (-(item[1] * (idf.get(item[0], 1.5) + 0.4)), first_pos[item[0]]),
    )
    chosen: list[str] = []
    seen_stems: set[str] = set()
    for word, _score in scored:
        stem = _simple_stem(word)
        if stem in seen_stems:
            continue
        seen_stems.add(stem)
        chosen.append(word)
        if len(chosen) >= 3:
            break
    chosen.sort(key=lambda word: first_pos[word])
    if chosen:
        return _smart_title(_join_words(chosen))
    if block_sentences:
        first = tidy_sentence(block_sentences[0]["text"]).rstrip(".…")
        words = first.split()[:8]
        if words:
            return _smart_title(" ".join(words)) + ("…" if len(first.split()) > 8 else "")
    return "Class discussion"


def _make_blocks(sentences: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    if not sentences:
        return []
    total = max(duration, sentences[-1]["end"], 1.0)
    if len(sentences) < 5 or total < 90:
        target = 1
    else:
        target = max(2, min(10, int(round(total / 900.0))))
        target = min(target, len(sentences))
    boundaries: list[float] = [0.0]
    block_len = total / target
    for index in range(1, target):
        nominal = index * block_len
        previous = boundaries[-1]
        window = max(30.0, block_len * 0.32)
        candidates = [
            s for s in sentences
            if abs(s["start"] - nominal) <= window
            and s["start"] > previous + max(45.0, block_len * 0.42)
            and TOPIC_CUE_RE.search(s["text"])
            and not _is_question(s["text"])
            and _word_count(s["text"]) <= 30
        ]
        if candidates:
            boundary = min(candidates, key=lambda s: abs(s["start"] - nominal))["start"]
        else:
            boundary = nominal
        boundaries.append(max(boundary, previous + 1.0))
    boundaries.sort()
    edges = [0.0] + boundaries[1:] + [float("inf")]
    blocks: list[dict[str, Any]] = []
    for index in range(len(edges) - 1):
        block_sentences = [s for s in sentences if edges[index] <= s["start"] < edges[index + 1]]
        if block_sentences:
            blocks.append({"start": edges[index], "sentences": block_sentences})
    for index, block in enumerate(blocks):
        for sentence in block["sentences"]:
            sentence["block"] = index
    return blocks


def _build_topics(blocks: list[dict[str, Any]], all_sentences: list[dict[str, Any]], idf: dict[str, float]) -> list[dict[str, Any]]:
    topics: list[dict[str, Any]] = []
    used_titles: set[str] = set()
    for block in blocks:
        block_sentences = block["sentences"]
        block_start = block_sentences[0]["start"]
        block_end = block_sentences[-1]["end"]
        block_span = max(1.0, block_end - block_start)

        heading: str | None = None
        heading_sentence: dict[str, Any] | None = None
        for index, sentence in enumerate(block_sentences[:6]):
            if sentence["start"] - block_start > block_span * 0.5:
                break
            candidate = _topic_heading_from_cue(sentence["text"])
            if candidate and len(candidate) >= 4:
                heading = candidate
                heading_sentence = sentence
                break

        if not heading:
            heading = _keyword_title(block_sentences, idf)
        base_title = heading
        suffix = 2
        while heading.lower() in used_titles:
            heading = f"{base_title} ({suffix})"
            suffix += 1
        used_titles.add(heading.lower())

        detail_sentence = None
        for sentence in sorted(block_sentences, key=lambda s: -_score_sentence(s, idf)):
            if sentence is heading_sentence:
                continue
            if _is_question(sentence["text"]) or EXAM_RE.search(sentence["text"]):
                continue
            if re.match(r"^(?:also\b|remember\b|for the exam\b|your homework\b|for homework\b|don'?t forget\b)", sentence["text"], re.I):
                continue
            if re.match(r"^(?:this|that|these|those|it|which|therefore|thus|hence)\b", sentence["text"], re.I):
                continue
            if _normalize_space(sentence["text"]) in {_normalize_space(heading), _normalize_space(base_title)}:
                continue
            if _word_count(sentence["text"]) < 6:
                continue
            detail_sentence = sentence
            break
        if detail_sentence is None:
            detail_sentence = heading_sentence or block_sentences[0]

        topics.append(
            {
                "title": heading,
                "timestamp": format_timestamp(block_start),
                "detail": tidy_sentence(detail_sentence["text"], max_words=42),
                "_heading_text": heading_sentence["text"] if heading_sentence else "",
                "_detail_text": detail_sentence["text"],
            }
        )
    return topics


# ---------------------------------------------------------------------------
# Scoring and section extraction
# ---------------------------------------------------------------------------

def _score_sentence(sentence: dict[str, Any], idf: dict[str, float]) -> float:
    text = sentence["text"]
    words = _word_count(text)
    if words < 4:
        return -10.0
    tokens = _tokenize(text)
    if not tokens:
        return -5.0
    unique = set(tokens)
    score = sum(idf.get(token, 1.5) for token in unique) / math.sqrt(len(tokens))
    if words < 6:
        score *= 0.45
    elif words < 9:
        score *= 0.82
    elif words <= 32:
        score *= 1.0
    elif words <= 46:
        score *= 0.86
    else:
        score *= 0.58

    if _is_question(text):
        score -= 2.8
    # Sentences that start with "Therefore" or "This" depend on the sentence
    # before them. They make weak standalone bullets, so prefer full ideas.
    if re.match(r"^(?:therefore|thus|hence|then|such)\b", text, re.I):
        score -= 1.8
    elif re.match(r"^(?:this|that|these|those|it|which)\b", text, re.I):
        score -= 0.7
    if LOW_VALUE_RE.search(text):
        score -= 3.0
    if FILLER_PREFIX_RE.match(text) and words < 12:
        score -= 0.4
    if IMPORTANT_CUE_RE.search(text):
        score += 2.2
    if DEFINITION_CUE_RE.search(text):
        score += 1.5
    if re.search(r"\b(first|second|third|next|then|finally|step \d+)\b", text, re.I):
        score += 0.45
    if re.search(r"\b(for example|for instance|such as|suppose|imagine)\b", text, re.I):
        score -= 0.35
    if re.search(r"\b\d+(?:\.\d+)?\s*(?:%|percent|million|billion|thousand|years?|hours?|minutes?)\b", text, re.I):
        score += 0.35
    return score


def _is_exam_note(text: str) -> bool:
    if not EXAM_RE.search(text):
        return False
    # "test" used as a verb is common in coding and science classes. Require a
    # noun-like context for the bare word.
    if re.search(r"\b(?:exam|exams|quiz|quizzes|midterm|mid-term|assignment|assignments|homework|due date|due by|due on|deadline|submit|submission|hand in|turn in|study guide|grading|extra credit|final exam|unit test|pop quiz)\b", text, re.I):
        return True
    if re.search(r"\b(?:the|an?|our|your|this|that|these|those|next|final|midterm|unit|weekly|practice|first|second|third)\s+(?:test|tests)\b", text, re.I):
        return True
    if re.search(r"\b(?:test|tests)\s+(?:will|is|are|covers?|cover|has|have|on)\b", text, re.I):
        return True
    if re.search(r"\b(?:will be on|appear on|covered on)\b.*\b(?:test|exam|quiz)\b", text, re.I):
        return True
    return False


def _exam_type(text: str) -> str:
    if ASSIGNMENT_RE.search(text) and re.search(r"\b(?:exam|test|quiz|midterm)\b", text, re.I):
        return "Exam / assignment"
    if ASSIGNMENT_RE.search(text):
        return "Assignment"
    return "Exam / quiz"


def _extract_definition(sentence: dict[str, Any]) -> dict[str, Any] | None:
    text = FILLER_PREFIX_RE.sub("", sentence["text"]).strip()
    if _is_question(text) or _word_count(text) < 5 or _word_count(text) > 48:
        return None

    term: str | None = None
    definition: str | None = None

    match = re.match(
        r"^(?P<term>[A-Za-z][A-Za-z0-9'’\- ]{1,46}?)\s+(?:is|are)\s+"
        r"(?P<pred>(?:defined as|called|known as|referred to as|described as|named)\s+.+)$",
        text,
        re.I,
    )
    if match:
        term = match.group("term").strip()
        definition = match.group("pred").strip()
        definition = re.sub(r"^(?:defined as|described as)\s+", "", definition, flags=re.I)
        definition = re.sub(r"^(?:is|are)\s+", "", definition, flags=re.I)
    else:
        match = re.match(
            r"^(?P<term>[A-Za-z][A-Za-z0-9'’\- ]{1,46}?)\s+(?:is|are)\s+"
            r"(?P<pred>(?:a|an|the|when|where|something that|someone who|any|all|not|refers to|means|"
            r"consists of|stands for|occurs when|involves|describes|represents)\b.+)$",
            text,
            re.I,
        )
        if match:
            term = match.group("term").strip()
            definition = match.group("pred").strip()
        else:
            match = re.match(
                r"^(?P<term>[A-Za-z][A-Za-z0-9'’\- ]{1,46}?)\s+(?P<verb>refers to|means|stands for|describes|"
                r"is defined as|are defined as|is called|are called|is known as|are known as)\s+(?P<pred>.+)$",
                text,
                re.I,
            )
            if match:
                term = match.group("term").strip()
                definition = match.group("pred").strip()
                if not definition:
                    return None

    if not term or not definition:
        return None
    term = FILLER_PREFIX_RE.sub("", term).strip()
    term = re.sub(r"^(?:the|a|an)\s+", "", term, flags=re.I).strip()
    if not term or len(term.split()) > 5:
        return None
    if term.lower() in {"i", "we", "you", "they", "he", "she", "it", "this", "that", "there", "here", "today", "tomorrow", "yesterday", "now", "one", "what", "which", "who", "my", "our", "your", "his", "her", "their", "its", "everyone", "everything", "someone", "something", "this class", "this lecture", "the exam", "the test", "the quiz", "homework", "the homework"}:
        return None
    # Reject clause-like terms such as "What I want to say is ..." and meta
    # phrases such as "The first topic is ...".
    if re.search(r"\b(?:i|we|you|they|he|she|who|which|that|because|if|when|and|but|or)\b", term, re.I):
        return None
    if re.search(r"\b(?:topic|question|example|reason|difference|answer|point|idea|goal|purpose|agenda|plan|step|part|thing|rule)\b", term, re.I):
        return None
    definition = definition.strip(" ,;:-")
    if _word_count(definition) < 3:
        return None
    if not _ends_sentence(definition):
        definition += "."
    return {
        "term": term[0].upper() + term[1:],
        "definition": definition[0].upper() + definition[1:],
        "timestamp": format_timestamp(sentence["start"]),
        "_sentence_text": sentence["text"],
    }


def _select_diverse(candidates: list[dict[str, Any]], limit: int, used: set[str], block_penalty: float = 1.6) -> list[dict[str, Any]]:
    selected: list[dict[str, Any]] = []
    block_counts: Counter[int] = Counter()
    remaining = list(candidates)
    while remaining and len(selected) < limit:
        best_index = -1
        best_value = -float("inf")
        for index, sentence in enumerate(remaining):
            norm = _normalize_space(sentence["text"])
            if norm in used:
                continue
            value = sentence["_score"] - block_penalty * block_counts[sentence.get("block", 0)]
            if value > best_value:
                best_value = value
                best_index = index
        if best_index < 0:
            break
        chosen = remaining.pop(best_index)
        norm = _normalize_space(chosen["text"])
        if norm in used:
            continue
        used.add(norm)
        selected.append(chosen)
        block_counts[chosen.get("block", 0)] += 1
    return selected


def _item(sentence: dict[str, Any], with_speaker: bool = False) -> dict[str, Any]:
    item = {"text": tidy_sentence(sentence["text"], max_words=55), "timestamp": format_timestamp(sentence["start"])}
    if with_speaker:
        item["speaker"] = sentence.get("speaker", "")
    return item


# ---------------------------------------------------------------------------
# Built-in summary
# ---------------------------------------------------------------------------

def summarize_builtin(segments: Iterable[dict[str, Any]], meta: dict[str, Any] | None = None) -> dict[str, Any]:
    meta = dict(meta or {})
    sentences = build_sentences(segments)
    duration = float(meta.get("duration_seconds") or 0)
    if sentences:
        duration = max(duration, sentences[-1]["end"])
    meta["duration_seconds"] = duration

    if not sentences:
        return {
            "overview": "No speech was found in the recording, so there is nothing to summarize.",
            "topics": [],
            "key_points": [],
            "definitions": [],
            "exam_notes": [],
            "questions": [],
            "highlights": [],
        }

    document_frequency: Counter[str] = Counter()
    tokenized: list[list[str]] = []
    for sentence in sentences:
        tokens = _tokenize(sentence["text"])
        tokenized.append(tokens)
        document_frequency.update(set(tokens))
    total = len(sentences)
    idf = {word: math.log((total + 1) / (count + 1)) + 1.0 for word, count in document_frequency.items()}

    total_counts: Counter[str] = Counter()
    first_seen: dict[str, int] = {}
    for index, tokens in enumerate(tokenized):
        for token in tokens:
            if token in GENERIC_TOPIC_WORDS or len(token) < 3:
                continue
            total_counts[token] += 1
            first_seen.setdefault(token, index)
    keyword_ranking = sorted(
        total_counts.items(),
        key=lambda item: (-(item[1] * (idf.get(item[0], 1.5) + 0.4)), first_seen[item[0]]),
    )
    top_keywords: list[str] = []
    seen_keyword_stems: set[str] = set()
    for word, _count in keyword_ranking:
        stem = _simple_stem(word)
        if stem in seen_keyword_stems:
            continue
        seen_keyword_stems.add(stem)
        top_keywords.append(word)
        if len(top_keywords) >= 5:
            break

    for sentence in sentences:
        sentence["_score"] = _score_sentence(sentence, idf)

    blocks = _make_blocks(sentences, duration)
    topics = _build_topics(blocks, sentences, idf)

    used: set[str] = set()
    used_topic_texts: set[str] = set()
    for topic in topics:
        for key in ("_heading_text", "_detail_text"):
            if topic.get(key):
                used_topic_texts.add(_normalize_space(topic[key]))
    used.update(used_topic_texts)

    # Definitions
    definitions_all: list[dict[str, Any]] = []
    seen_terms: set[str] = set()
    for sentence in sentences:
        entry = _extract_definition(sentence)
        if not entry:
            continue
        key = entry["term"].lower()
        if key in seen_terms:
            continue
        seen_terms.add(key)
        definitions_all.append(entry)
    used.update(_normalize_space(entry["_sentence_text"]) for entry in definitions_all)
    definitions = definitions_all[:8]

    # Exam and assignment notes. Join notes that are said back-to-back (for
    # example "For the exam, know X. It will be on the test on Friday.") so the
    # advice reads as one complete point.
    exam_seen: set[str] = set()
    exam_groups: list[dict[str, Any]] = []
    for sentence in sentences:
        if not _is_exam_note(sentence["text"]):
            continue
        norm = _normalize_space(sentence["text"])
        if norm in exam_seen:
            continue
        exam_seen.add(norm)
        if (
            exam_groups
            and exam_groups[-1]["speaker"] == sentence["speaker"]
            and sentence["start"] - exam_groups[-1]["_last_end"] <= 8.0
        ):
            exam_groups[-1]["_raw"] += " " + sentence["text"]
            exam_groups[-1]["_last_end"] = sentence["end"]
        else:
            exam_groups.append(
                {
                    "_raw": sentence["text"],
                    "_last_end": sentence["end"],
                    "speaker": sentence["speaker"],
                    "timestamp": format_timestamp(sentence["start"]),
                }
            )
    exam_notes = [
        {
            "text": tidy_sentence(group["_raw"], max_words=64),
            "type": _exam_type(group["_raw"]),
            "timestamp": group["timestamp"],
        }
        for group in exam_groups
    ]
    used.update(_normalize_space(item["text"]) for item in exam_notes)

    # Questions asked
    question_seen: set[str] = set()
    questions: list[dict[str, Any]] = []
    for sentence in sentences:
        if not _is_question(sentence["text"]):
            continue
        if _word_count(sentence["text"]) < 3 or FILLER_QUESTION_RE.search(sentence["text"]):
            continue
        # A topic heading such as "Next topic: why do cells divide?" is not a
        # question from the class discussion.
        if TOPIC_CUE_RE.search(sentence["text"]) and ":" in sentence["text"]:
            continue
        norm = _normalize_space(sentence["text"])
        if norm in question_seen:
            continue
        question_seen.add(norm)
        questions.append(_item(sentence, with_speaker=True))

    # Key point candidates
    candidates = [
        sentence for sentence in sentences
        if not _is_question(sentence["text"])
        and _word_count(sentence["text"]) >= 6
        and not LOW_VALUE_RE.search(sentence["text"])
        and not _is_exam_note(sentence["text"])
        and _normalize_space(sentence["text"]) not in used
    ]
    candidates.sort(key=lambda s: -s["_score"])
    key_sentences = _select_diverse(candidates, 8, used, block_penalty=1.4)
    if not key_sentences:
        # Very short recordings may use their only good sentence as the topic
        # detail. Reuse it here instead of printing "No key points".
        fallback = [
            sentence for sentence in sentences
            if not _is_question(sentence["text"])
            and _word_count(sentence["text"]) >= 6
            and not LOW_VALUE_RE.search(sentence["text"])
            and not _is_exam_note(sentence["text"])
        ]
        fallback.sort(key=lambda s: -s["_score"])
        key_sentences = _select_diverse(fallback, 4, set(), block_penalty=1.4)
    # Key points read best in class order. Keep track of the strongest
    # standalone one for the overview before sorting.
    overview_candidates = [
        sentence for sentence in key_sentences
        if not re.match(r"^(?:this|that|these|those|it|which|therefore|thus|hence)\b", tidy_sentence(sentence["text"]), re.I)
    ] or key_sentences
    overview_sentence = max(overview_candidates, key=lambda sentence: sentence["_score"], default=None)
    key_sentences.sort(key=lambda sentence: sentence["start"])
    key_points = [_item(sentence) for sentence in key_sentences]

    # Highlights: keep them separate from key points so the summary does not
    # repeat itself. For a very short recording, reuse the best key points.
    remaining = [s for s in candidates if _normalize_space(s["text"]) not in used]
    highlight_sentences = _select_diverse(remaining, 6, used, block_penalty=1.0)
    if len(highlight_sentences) < 3:
        existing = {_normalize_space(s["text"]) for s in highlight_sentences}
        for sentence in key_sentences:
            norm = _normalize_space(sentence["text"])
            if norm not in existing:
                highlight_sentences.append(sentence)
                existing.add(norm)
            if len(highlight_sentences) >= 3:
                break
    highlight_sentences.sort(key=lambda s: s["start"])
    highlights = [_item(sentence) for sentence in highlight_sentences]

    # Overview: topics in order, the main focus, and the strongest key point.
    overview_parts: list[str] = []
    duration_label = format_duration(duration)
    if topics:
        titles = [topic["title"] for topic in topics]
        if len(titles) == 1:
            overview_parts.append(f"This {duration_label} class focused on {titles[0]}.")
        elif len(titles) == 2:
            overview_parts.append(f"This {duration_label} class covered 2 main topics: {titles[0]} and {titles[1]}.")
        else:
            overview_parts.append(
                f"This {duration_label} class covered {len(titles)} main topics, from {titles[0]} to {titles[-1]}."
            )
    else:
        overview_parts.append(f"This {duration_label} class recording has {len(sentences)} statements in the transcript.")
    focus = [word for word in top_keywords[:3] if word not in GENERIC_TOPIC_WORDS]
    if len(topics) == 1:
        # With one topic, the keyword-based title often already lists the main
        # focus. Do not repeat the same words in the overview.
        title_lower = topics[0]["title"].lower() if topics else ""
        if all(word.lower() in title_lower for word in focus):
            focus = []
    if focus:
        overview_parts.append(f"The main focus was {_join_words(focus)}.")
    if overview_sentence is not None:
        overview_parts.append(f"One key idea: {tidy_sentence(overview_sentence['text'], max_words=55)}")

    summary_topics = [
        {"title": topic["title"], "timestamp": topic["timestamp"], "detail": topic["detail"]}
        for topic in topics
    ]
    clean_definitions = [
        {"term": entry["term"], "definition": entry["definition"], "timestamp": entry["timestamp"]}
        for entry in definitions
    ]
    return {
        "overview": " ".join(overview_parts),
        "topics": summary_topics,
        "key_points": key_points,
        "definitions": clean_definitions,
        "exam_notes": exam_notes,
        "questions": questions,
        "highlights": highlights,
    }


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------

def _render_topic_md(topic: dict[str, Any], index: int) -> str:
    ts = f" ({topic['timestamp']})" if topic.get("timestamp") else ""
    detail = f" — {topic['detail']}" if topic.get("detail") else ""
    return f"{index}. **{topic['title']}**{ts}{detail}"


def _render_item_md(item: dict[str, Any], prefix: str = "") -> str:
    ts = f"**[{item['timestamp']}]** " if item.get("timestamp") else ""
    return f"- {ts}{prefix}{item['text']}"


def render_markdown(summary: dict[str, Any], meta: dict[str, Any]) -> str:
    title = meta.get("title") or "Zoom Class"
    lines: list[str] = [f"# Class Summary: {title}", ""]
    lines.append(f"**Date:** {meta.get('date_label', '')}  ")
    lines.append(f"**Length:** {format_duration(meta.get('duration_seconds'))}  ")
    lines.append(f"**Summary mode:** {meta.get('engine_label', 'Built-in (offline)')}  ")
    if meta.get("warnings"):
        lines.append(f"**Note:** {' '.join(meta['warnings'])}  ")
    lines.append("")

    lines += ["## Overview", "", summary.get("overview") or "No overview was produced.", ""]

    lines += ["## Main Topics (in order)", ""]
    if summary.get("topics"):
        for index, topic in enumerate(summary["topics"], 1):
            lines.append(_render_topic_md(topic, index))
    else:
        lines.append("No distinct topics were detected.")
    lines.append("")

    lines += ["## Key Points and Definitions", "", "### Key Points", ""]
    if summary.get("key_points"):
        for item in summary["key_points"]:
            lines.append(_render_item_md(item))
    else:
        lines.append("No key points were detected.")
    lines.append("")

    lines += ["### Definitions", ""]
    if summary.get("definitions"):
        for entry in summary["definitions"]:
            definition = entry.get("definition", "").rstrip()
            if definition and not _ends_sentence(definition):
                definition += "."
            ts = f" ({entry['timestamp']})" if entry.get("timestamp") else ""
            lines.append(f"- **{entry.get('term', 'Term')}** — {definition}{ts}")
    else:
        lines.append("No explicit definitions were detected.")
    lines.append("")

    lines += ["## Exam and Assignment Notes", ""]
    if summary.get("exam_notes"):
        for entry in summary["exam_notes"]:
            ts = f"**[{entry['timestamp']}]** " if entry.get("timestamp") else ""
            label = entry.get("type") or "Exam / assignment"
            lines.append(f"- {ts}**{label}:** {entry.get('text', '')}")
    else:
        lines.append("No exam or assignment details were mentioned in the transcript.")
    lines.append("")

    lines += ["## Questions Asked", ""]
    if summary.get("questions"):
        for entry in summary["questions"]:
            ts = f"**[{entry['timestamp']}]** " if entry.get("timestamp") else ""
            speaker = f"{entry.get('speaker')}: " if entry.get("speaker") else ""
            lines.append(f"- {ts}{speaker}{entry.get('text', '')}")
    else:
        lines.append("No questions were detected in the transcript.")
    lines.append("")

    lines += ["## Highlights", ""]
    if summary.get("highlights"):
        for item in summary["highlights"]:
            lines.append(_render_item_md(item))
    else:
        lines.append("No highlights were detected.")
    lines.append("")

    lines += [
        "---",
        f"*Generated on {meta.get('generated_label', '')} from the class transcript. "
        "Check important details against the recording.*",
        "",
    ]
    return "\n".join(lines)


def render_text(summary: dict[str, Any], meta: dict[str, Any]) -> str:
    title = (meta.get("title") or "Zoom Class").upper()
    lines: list[str] = [f"CLASS SUMMARY: {title}", "=" * min(72, len(title) + 15), ""]
    lines.append(f"Date: {meta.get('date_label', '')}")
    lines.append(f"Length: {format_duration(meta.get('duration_seconds'))}")
    lines.append(f"Summary mode: {meta.get('engine_label', 'Built-in (offline)')}")
    if meta.get("warnings"):
        lines.append(f"Note: {' '.join(meta['warnings'])}")
    lines.append("")

    def section(name: str) -> None:
        lines.extend([name.upper(), "-" * len(name), ""])

    section("Overview")
    lines.extend([summary.get("overview") or "No overview was produced.", ""])

    section("Main Topics (in order)")
    if summary.get("topics"):
        for index, topic in enumerate(summary["topics"], 1):
            ts = f" ({topic['timestamp']})" if topic.get("timestamp") else ""
            lines.append(f"{index}. {topic['title']}{ts}")
            if topic.get("detail"):
                lines.append(f"   {topic['detail']}")
    else:
        lines.append("No distinct topics were detected.")
    lines.append("")

    section("Key Points and Definitions")
    lines.append("Key Points:")
    if summary.get("key_points"):
        for item in summary["key_points"]:
            ts = f"[{item['timestamp']}] " if item.get("timestamp") else ""
            lines.append(f"  - {ts}{item['text']}")
    else:
        lines.append("  No key points were detected.")
    lines.append("")
    lines.append("Definitions:")
    if summary.get("definitions"):
        for entry in summary["definitions"]:
            definition = entry.get("definition", "").rstrip()
            if definition and not _ends_sentence(definition):
                definition += "."
            ts = f" ({entry['timestamp']})" if entry.get("timestamp") else ""
            lines.append(f"  - {entry.get('term', 'Term')}: {definition}{ts}")
    else:
        lines.append("  No explicit definitions were detected.")
    lines.append("")

    section("Exam and Assignment Notes")
    if summary.get("exam_notes"):
        for entry in summary["exam_notes"]:
            ts = f"[{entry['timestamp']}] " if entry.get("timestamp") else ""
            lines.append(f"- {ts}{entry.get('type') or 'Exam / assignment'}: {entry.get('text', '')}")
    else:
        lines.append("No exam or assignment details were mentioned in the transcript.")
    lines.append("")

    section("Questions Asked")
    if summary.get("questions"):
        for entry in summary["questions"]:
            ts = f"[{entry['timestamp']}] " if entry.get("timestamp") else ""
            speaker = f"{entry.get('speaker')}: " if entry.get("speaker") else ""
            lines.append(f"- {ts}{speaker}{entry.get('text', '')}")
    else:
        lines.append("No questions were detected in the transcript.")
    lines.append("")

    section("Highlights")
    if summary.get("highlights"):
        for item in summary["highlights"]:
            ts = f"[{item['timestamp']}] " if item.get("timestamp") else ""
            lines.append(f"- {ts}{item['text']}")
    else:
        lines.append("No highlights were detected.")
    lines.append("")
    lines.append(f"Generated on {meta.get('generated_label', '')} from the class transcript.")
    lines.append("Check important details against the recording.")
    lines.append("")
    return "\n".join(lines)


def render_transcript_markdown(segments: Iterable[dict[str, Any]], meta: dict[str, Any]) -> str:
    turns = build_turns(segments)
    title = meta.get("title") or "Zoom Class"
    lines = [f"# Transcript: {title}", ""]
    lines.append(f"**Date:** {meta.get('date_label', '')}  ")
    lines.append(f"**Length:** {format_duration(meta.get('duration_seconds'))}  ")
    lines.append(f"**Speech model:** Whisper {meta.get('whisper_model', '')}  ")
    lines.append("")
    lines.append("*Speaker labels come from the audio source: \"Teacher / class\" is the Zoom or system audio, and \"You (mic)\" is your microphone.*")
    lines.append("")
    for turn in turns:
        lines.append(f"**[{format_timestamp(turn['start'])}] {turn['speaker']}:** {turn['text']}")
        lines.append("")
    if not turns:
        lines.append("No speech was found.")
        lines.append("")
    return "\n".join(lines)


def render_transcript_text(segments: Iterable[dict[str, Any]], meta: dict[str, Any]) -> str:
    turns = build_turns(segments)
    title = meta.get("title") or "Zoom Class"
    lines = [f"TRANSCRIPT: {title}", f"Date: {meta.get('date_label', '')}", f"Length: {format_duration(meta.get('duration_seconds'))}", ""]
    for turn in turns:
        lines.append(f"[{format_timestamp(turn['start'])}] {turn['speaker']}: {turn['text']}")
        lines.append("")
    if not turns:
        lines.append("No speech was found.")
        lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Normalization for AI-generated summaries
# ---------------------------------------------------------------------------

def clean_timestamp(value: Any) -> str:
    text = _collapse(value)
    match = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", text)
    if not match:
        return ""
    first, second, third = match.groups()
    if third is not None:
        return f"{int(first):02d}:{int(second):02d}:{int(third):02d}"
    return f"{int(first):02d}:{int(second):02d}"


def normalize_ai_summary(raw: Any) -> dict[str, Any]:
    """Turn a model's JSON into the same structure as summarize_builtin()."""
    if not isinstance(raw, dict):
        raise ValueError("The summary model did not return a JSON object.")

    def text_of(value: Any) -> str:
        if isinstance(value, str):
            return _collapse(value)
        if isinstance(value, dict):
            return _collapse(value.get("text") or value.get("detail") or value.get("title") or "")
        return ""

    def list_of(value: Any) -> list[Any]:
        if isinstance(value, list):
            return value
        if value in (None, ""):
            return []
        return [value]

    def item_of(value: Any, speaker: bool = False) -> dict[str, Any] | None:
        if isinstance(value, str):
            text = _collapse(value)
            timestamp = ""
            match = re.match(r"^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[—\-–:]?\s*(.+)$", text)
            if match:
                timestamp = clean_timestamp(match.group(1))
                text = match.group(2).strip()
            return {"text": text, "timestamp": timestamp} if text else None
        if isinstance(value, dict):
            text = text_of(value)
            if not text:
                return None
            item: dict[str, Any] = {"text": text, "timestamp": clean_timestamp(value.get("timestamp"))}
            if speaker and value.get("speaker"):
                item["speaker"] = _collapse(value.get("speaker"))
            return item
        return None

    overview = _collapse(raw.get("overview")) or "No overview was produced."

    topics: list[dict[str, Any]] = []
    for value in list_of(raw.get("topics")):
        if isinstance(value, str):
            title = _collapse(value)
            if title:
                topics.append({"title": title, "timestamp": "", "detail": ""})
        elif isinstance(value, dict):
            title = _collapse(value.get("title") or value.get("topic") or value.get("name"))
            if title:
                topics.append(
                    {
                        "title": title,
                        "timestamp": clean_timestamp(value.get("timestamp")),
                        "detail": _collapse(value.get("detail") or value.get("description") or value.get("summary")),
                    }
                )

    key_points = [item for item in (item_of(v) for v in list_of(raw.get("key_points"))) if item]
    highlights = [item for item in (item_of(v) for v in list_of(raw.get("highlights"))) if item]
    questions = [item for item in (item_of(v, speaker=True) for v in list_of(raw.get("questions"))) if item]

    definitions: list[dict[str, Any]] = []
    for value in list_of(raw.get("definitions")):
        if isinstance(value, str):
            text = _collapse(value)
            if "—" in text or " - " in text:
                separator = "—" if "—" in text else " - "
                term, definition = text.split(separator, 1)
                definitions.append({"term": _collapse(term), "definition": _collapse(definition), "timestamp": ""})
            elif text:
                definitions.append({"term": "Definition", "definition": text, "timestamp": ""})
        elif isinstance(value, dict):
            term = _collapse(value.get("term") or value.get("name"))
            definition = _collapse(value.get("definition") or value.get("meaning"))
            if term and definition:
                definitions.append({"term": term, "definition": definition, "timestamp": clean_timestamp(value.get("timestamp"))})

    exam_notes: list[dict[str, Any]] = []
    for value in list_of(raw.get("exam_notes")):
        if isinstance(value, str):
            item = item_of(value)
            if item:
                exam_notes.append({"text": item["text"], "type": _exam_type(item["text"]), "timestamp": item["timestamp"]})
        elif isinstance(value, dict):
            text = text_of(value)
            if text:
                exam_notes.append(
                    {
                        "text": text,
                        "type": _collapse(value.get("type")) or _exam_type(text),
                        "timestamp": clean_timestamp(value.get("timestamp")),
                    }
                )

    return {
        "overview": overview,
        "topics": topics,
        "key_points": key_points,
        "definitions": definitions,
        "exam_notes": exam_notes,
        "questions": questions,
        "highlights": highlights,
    }


def format_llm_transcript(segments: Iterable[dict[str, Any]], max_chars: int | None = None) -> str:
    turns = build_turns(segments)
    lines = [f"[{format_timestamp(turn['start'])}] {turn['speaker']}: {turn['text']}" for turn in turns]
    text = "\n".join(lines)
    if max_chars and len(text) > max_chars:
        text = text[:max_chars]
    return text

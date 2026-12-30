
import re
import unicodedata
from datetime import datetime

try:
    import spacy
except ModuleNotFoundError:
    spacy = None


# Load spaCy model
nlp = spacy.load("en_core_web_sm") if spacy is not None else None


def clean_text(text: str) -> str:
    """Clean extracted document text."""

    # Remove private-use characters from PDF icon fonts
    text = "".join(
        char for char in text
        if unicodedata.category(char) != "Co"
    )

    # Normalize whitespace
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)

    return text.strip()


def extract_dates(text: str) -> list:
    """Extract dates in commonly used formats."""

    date_pattern = re.compile(
        r"\b(?:"
        r"\d{4}-\d{1,2}-\d{1,2}"
        r"|"
        r"\d{1,2}[/-]\d{1,2}[/-]\d{2,4}"
        r"|"
        r"\d{1,2}(?:st|nd|rd|th)?\s+"
        r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|"
        r"May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|"
        r"Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
        r"\.?,?\s+\d{4}"
        r"|"
        r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|"
        r"May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|"
        r"Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
        r"\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?"
        r")\b",
        re.IGNORECASE
    )

    results = []
    for match in date_pattern.finditer(text):
        date_text = match.group()
        context = sentence_context(text, match.start(), match.end())
        results.append({
            "text": date_text,
            "type": "DATE",
            "parsed_date": parse_full_date(date_text),
            "context": context,
        })
    return results


def sentence_context(text: str, start: int, end: int) -> str:
    sentence_start = max(
        text.rfind(".", 0, start),
        text.rfind("!", 0, start),
        text.rfind("?", 0, start),
        text.rfind("\n", 0, start),
    ) + 1
    sentence_ends = [
        position
        for marker in (".", "!", "?", "\n")
        if (position := text.find(marker, end)) >= 0
    ]
    sentence_end = min(sentence_ends) + 1 if sentence_ends else len(text)
    return text[sentence_start:sentence_end].strip()


def parse_full_date(value: str) -> str | None:
    numeric = re.fullmatch(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})", value.strip())
    if numeric:
        first, second, year = (int(part) for part in numeric.groups())
        if first > 12 and second <= 12:
            return datetime(year, second, first).date().isoformat()
        if second > 12 and first <= 12:
            return datetime(year, first, second).date().isoformat()
        return None
    formats = (
        "%Y-%m-%d",
        "%B %d, %Y",
        "%B %d %Y",
        "%b %d, %Y",
        "%b %d %Y",
        "%d %B %Y",
        "%d %b %Y",
        "%d %B, %Y",
        "%d %b, %Y",
    )
    normalized = re.sub(r"(\d)(st|nd|rd|th)\b", r"\1", value, flags=re.IGNORECASE)
    for date_format in formats:
        try:
            return datetime.strptime(normalized, date_format).date().isoformat()
        except ValueError:
            continue
    return None


def extract_money(text: str) -> list:
    """Extract common currency amounts."""

    money_pattern = re.compile(
        r"(?<!\w)(?:"
        r"(?:₹|Rs\.?|INR)\s*[\d,]+(?:\.\d{1,2})?"
        r"|"
        r"[\d,]+(?:\.\d{1,2})?\s*(?:rupees|INR)"
        r"|"
        r"(?:\$|USD)\s*[\d,]+(?:\.\d{1,2})?"
        r"|"
        r"(?:€|EUR)\s*[\d,]+(?:\.\d{1,2})?"
        r"|"
        r"(?:£|GBP)\s*[\d,]+(?:\.\d{1,2})?"
        r")",
        re.IGNORECASE
    )

    return [
        {
            "text": match.group().strip(),
            "type": "MONEY",
            "context": sentence_context(text, match.start(), match.end()),
        }
        for match in money_pattern.finditer(text)
    ]


def extract_tasks_and_events(text: str) -> dict:
    """Identify possible tasks and events using keyword rules."""

    sentences = re.split(r"(?<=[.!?])\s+|\n+", text)

    task_keywords = [
        "need to",
        "have to",
        "must",
        "should",
        "remember to",
        "todo",
        "to-do",
        "submit",
        "complete",
        "finish",
        "send",
        "prepare",
        "pay",
        "attend"
    ]

    event_keywords = [
        "meeting",
        "appointment",
        "interview",
        "conference",
        "webinar",
        "workshop",
        "event",
        "scheduled",
        "appointment",
        "call with"
    ]

    tasks = []
    events = []

    for sentence in sentences:
        sentence = re.sub(r"^[\s•*\-]+", "", sentence).strip()

        if not sentence:
            continue

        lower_sentence = sentence.lower()
        words = re.findall(r"\b[\w'-]+\b", sentence)
        if len(words) < 4 or len(sentence) < 16:
            continue
        if re.search(r"\b(?:to|for|and|or|because|with|on|by|the|a|an)$", lower_sentence):
            continue

        if any(keyword in lower_sentence for keyword in task_keywords):
            assignee_match = re.search(
                r"\b(?:assigned to|assignee\s*[:=])\s+([^,.;\n]+)",
                sentence,
                re.IGNORECASE,
            )
            assignee = None
            if assignee_match:
                assignee = re.split(
                    r"\b(?:by|before|due|on)\b",
                    assignee_match.group(1),
                    maxsplit=1,
                    flags=re.IGNORECASE,
                )[0].strip()
                assignee = assignee or None
            dates = extract_dates(sentence)
            tasks.append({
                "text": sentence,
                "type": "TASK",
                "assignee": assignee,
                "deadline": dates[0]["text"] if dates else None,
                "deadline_date": dates[0]["parsed_date"] if dates else None,
            })

        if any(keyword in lower_sentence for keyword in event_keywords):
            event_dates = extract_dates(sentence)
            events.append({
                "text": sentence,
                "type": "EVENT",
                "deadline": event_dates[0]["text"] if event_dates else None,
                "deadline_date": event_dates[0]["parsed_date"] if event_dates else None,
            })

    return {
        "tasks": tasks,
        "events": events
    }


def analyze_text(text: str) -> dict:
    """Analyze text and extract structured information."""

    if not text or not text.strip():
        raise ValueError("Text cannot be empty.")

    cleaned_text = clean_text(text)

    # Named Entity Recognition
    if nlp is not None:
        doc = nlp(cleaned_text)

        entities = []

        for entity in doc.ents:
            entity_context = next(
                (
                    sentence.strip()
                    for sentence in re.split(r"(?<=[.!?])\s+|\n+", cleaned_text)
                    if entity.text in sentence
                ),
                "",
            )
            entities.append({
                "text": entity.text,
                "label": entity.label_,
                "description": spacy.explain(entity.label_),
                "context": entity_context,
            })
    else:
        entities = []

    # Count entity categories
    entity_counts = {}

    for entity in entities:
        label = entity["label"]
        entity_counts[label] = entity_counts.get(label, 0) + 1

    # Structured information extraction
    dates = extract_dates(cleaned_text)
    money = extract_money(cleaned_text)
    task_event_results = extract_tasks_and_events(cleaned_text)
    people_and_organizations = [
        entity for entity in entities if entity["label"] in {"PERSON", "PER", "ORG"}
    ]
    for item in [*dates, *task_event_results["tasks"], *task_event_results["events"], *money]:
        context = item.get("context", item.get("text", ""))
        item["related_people"] = [
            entity["text"]
            for entity in people_and_organizations
            if entity["text"].casefold() in context.casefold()
        ]
    for entity in people_and_organizations:
        context = entity.get("context", "")
        escaped_name = re.escape(entity["text"])
        role_patterns = (
            rf"\b{escaped_name}\s*,?\s+(?:was appointed as|serves as|works as|acts as|is|was)\s+(?:the\s+|a\s+|an\s+)?(.+?)(?=\s+(?:at|for|of|with|on|in)\b|[,.;]|$)",
            rf"\b{escaped_name}\s*,\s+(?:the\s+|a\s+|an\s+)?(.+?)(?=\s+(?:at|for|of|with|on|in)\b|[,.;]|$)",
        )
        for pattern in role_patterns:
            role_match = re.search(pattern, context, re.IGNORECASE)
            if role_match:
                entity["role"] = role_match.group(1).strip()
                break
        entity["related_entities"] = [
            other["text"]
            for other in people_and_organizations
            if other["text"] != entity["text"]
            and other["text"].casefold() in context.casefold()
        ]
    for date in dates:
        date_context = date.get("context", "")
        date["related_tasks"] = [
            item["text"]
            for item in [*task_event_results["tasks"], *task_event_results["events"]]
            if item.get("context", item["text"]) == date_context
        ]

    return {
        "success": True,
        "original_characters": len(text),
        "cleaned_characters": len(cleaned_text),

        "entity_count": len(entities),
        "entity_counts": entity_counts,
        "entities": entities,

        "dates": dates,
        "date_count": len(dates),

        "money": money,
        "money_count": len(money),

        "tasks": task_event_results["tasks"],
        "task_count": len(task_event_results["tasks"]),

        "events": task_event_results["events"],
        "event_count": len(task_event_results["events"]),

        "cleaned_text_preview": cleaned_text[:1000]
    }

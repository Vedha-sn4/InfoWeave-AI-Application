import hashlib
import re
from datetime import date, datetime, timezone
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.document import Document, DocumentAnalysis
from app.models.task import Task

VALID_PRIORITIES = {"critical", "high", "medium", "low"}
VALID_STATUSES = {"pending", "in_progress", "completed", "overdue"}

PROJECT_PATTERN = re.compile(
    r"\b(?:Project\s+[A-Z][A-Za-z0-9_-]+|[A-Z][A-Za-z0-9_-]+\s+Project)\b"
)


def normalize_task_title(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    return cleaned[:295]


def make_task_dedupe_key(document_id: str | None, title: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", " ", title.casefold()).strip()
    raw = f"{document_id or 'manual'}:{normalized}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def infer_priority(text: str) -> str:
    lower = (text or "").lower()
    if any(k in lower for k in ("critical", "urgent", "asap", "immediately", "blocker", "emergency")):
        return "critical"
    if any(k in lower for k in ("high priority", "important", "must", "mandatory", "final deadline", "escalat")):
        return "high"
    if any(k in lower for k in ("optional", "low priority", "when possible", "nice to have", "if time")):
        return "low"
    return "medium"


def extract_project_name(text: str) -> str | None:
    match = PROJECT_PATTERN.search(text or "")
    if not match:
        return None
    name = re.sub(r"\s+", " ", match.group(0)).strip()
    if name.lower() in {"the project", "this project", "our project", "new project"}:
        return None
    return name[:160]


def parse_iso_date(value: str | None) -> date | None:
    if not value or not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except ValueError:
        return None


def effective_status(task: Task, today: date | None = None) -> str:
    """Compute overdue dynamically for incomplete tasks with past due dates."""
    current_day = today or date.today()
    if task.status == "completed":
        return "completed"
    if task.due_date and task.due_date < current_day:
        return "overdue"
    return task.status


def sync_overdue_statuses(db: Session) -> int:
    """Persist overdue status for tasks whose explicit due date has passed."""
    today = date.today()
    tasks = db.scalars(
        select(Task).where(
            Task.status.in_(["pending", "in_progress"]),
            Task.due_date.is_not(None),
            Task.due_date < today,
        )
    ).all()
    for task in tasks:
        task.status = "overdue"
        task.updated_at = datetime.now(timezone.utc)
    if tasks:
        db.commit()
    return len(tasks)


def _find_related_org(text: str, entities: list[dict]) -> str | None:
    lower = (text or "").casefold()
    for entity in entities:
        if entity.get("label") == "ORG":
            name = str(entity.get("text") or "").strip()
            if name and name.casefold() in lower:
                return name[:160]
    return None


def _find_related_person(assignee: str | None, text: str, entities: list[dict]) -> str | None:
    if assignee and assignee.strip():
        return assignee.strip()[:160]
    # Only return an assignee if explicitly indicated; do not guess from random mentions
    return None


def sync_tasks_from_analysis(
    db: Session,
    document: Document,
    analysis: dict,
    extra_action_items: list[str] | None = None,
) -> dict:
    """
    Create or update extracted tasks for a document.
    - Deduplicates using SHA-256 of (document_id, normalized_title).
    - Preserves manually edited tasks untouched.
    - Never invents deadlines or assignees.
    """
    entities = analysis.get("entities") or []
    candidate_items: list[dict] = []

    for item in analysis.get("tasks") or []:
        text = normalize_task_title(item.get("text") or "")
        if len(text) < 12:
            continue
        candidate_items.append(
            {
                "title": text,
                "description": "",
                "assignee": _find_related_person(item.get("assignee"), text, entities),
                "organization": _find_related_org(text, entities),
                "project": extract_project_name(f"{document.filename} {text}"),
                "due_date": parse_iso_date(item.get("deadline_date")),
                "due_date_text": item.get("deadline") or None,
                "priority": infer_priority(text),
                "source_excerpt": str(item.get("text") or "").strip()[:1000],
            }
        )

    for action_text in extra_action_items or []:
        title = normalize_task_title(action_text)
        if len(title) < 10:
            continue
        candidate_items.append(
            {
                "title": title,
                "description": "Extracted by AI document summary.",
                "assignee": None,
                "organization": _find_related_org(title, entities),
                "project": extract_project_name(f"{document.filename} {title}"),
                "due_date": None,
                "due_date_text": None,
                "priority": infer_priority(title),
                "source_excerpt": title[:1000],
            }
        )

    existing_by_key = {
        task.dedupe_key: task
        for task in db.scalars(
            select(Task).where(Task.document_id == document.id)
        ).all()
        if task.dedupe_key
    }

    created = 0
    skipped = 0
    updated = 0
    seen_keys: set[str] = set()
    now = datetime.now(timezone.utc)
    today = date.today()

    for item in candidate_items:
        dedupe_key = make_task_dedupe_key(document.id, item["title"])
        if dedupe_key in seen_keys:
            continue
        seen_keys.add(dedupe_key)

        existing = existing_by_key.get(dedupe_key)
        if existing:
            if existing.is_manually_edited:
                skipped += 1
                continue
            # Only fill missing fields without overwriting user-changed statuses
            changed = False
            if not existing.assignee and item["assignee"]:
                existing.assignee = item["assignee"]
                changed = True
            if not existing.organization and item["organization"]:
                existing.organization = item["organization"]
                changed = True
            if not existing.project and item["project"]:
                existing.project = item["project"]
                changed = True
            if not existing.due_date and item["due_date"]:
                existing.due_date = item["due_date"]
                changed = True
            if not existing.due_date_text and item["due_date_text"]:
                existing.due_date_text = item["due_date_text"]
                changed = True
            if changed:
                existing.updated_at = now
                updated += 1
            else:
                skipped += 1
            continue

        initial_status = "overdue" if (item["due_date"] and item["due_date"] < today) else "pending"
        task = Task(
            id=str(uuid4()),
            document_id=document.id,
            dedupe_key=dedupe_key,
            title=item["title"],
            description=item["description"],
            assignee=item["assignee"],
            organization=item["organization"],
            project=item["project"],
            due_date=item["due_date"],
            due_date_text=item["due_date_text"],
            priority=item["priority"] if item["priority"] in VALID_PRIORITIES else "medium",
            status=initial_status,
            source_excerpt=item["source_excerpt"],
            source_type="extracted",
            is_manually_edited=False,
            created_at=now,
            updated_at=now,
        )
        db.add(task)
        existing_by_key[dedupe_key] = task
        created += 1

    db.commit()
    return {"created": created, "updated": updated, "skipped": skipped}


def serialize_task(task: Task, filename_map: dict[str, str] | None = None) -> dict:
    computed_status = effective_status(task)
    doc_name = None
    if task.document_id and filename_map:
        doc_name = filename_map.get(task.document_id)
    return {
        "id": task.id,
        "document_id": task.document_id,
        "document_filename": doc_name,
        "title": task.title,
        "description": task.description,
        "assignee": task.assignee,
        "organization": task.organization,
        "project": task.project,
        "due_date": task.due_date.isoformat() if task.due_date else None,
        "due_date_text": task.due_date_text,
        "priority": task.priority,
        "status": computed_status,
        "source_excerpt": task.source_excerpt,
        "source_type": task.source_type,
        "is_manually_edited": task.is_manually_edited,
        "reminder_notified_at": (
            task.reminder_notified_at.isoformat() if task.reminder_notified_at else None
        ),
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "updated_at": task.updated_at.isoformat() if task.updated_at else None,
    }


def extract_tasks_for_all_documents(db: Session) -> dict:
    rows = db.execute(
        select(DocumentAnalysis, Document)
        .join(Document, Document.id == DocumentAnalysis.document_id)
    ).all()
    total_created = 0
    total_updated = 0
    total_skipped = 0
    for analysis_row, document in rows:
        result = sync_tasks_from_analysis(db, document, analysis_row.analysis or {})
        total_created += result["created"]
        total_updated += result["updated"]
        total_skipped += result["skipped"]
    return {
        "documents_scanned": len(rows),
        "created": total_created,
        "updated": total_updated,
        "skipped": total_skipped,
    }

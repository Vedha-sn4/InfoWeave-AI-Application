from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.document import Document, DocumentAnalysis
from app.models.task import Task
from app.services.activity_service import log_activity
from app.services.knowledge_graph_service import sync_graph_for_document
from app.services.task_service import (
    VALID_PRIORITIES,
    VALID_STATUSES,
    effective_status,
    extract_tasks_for_all_documents,
    make_task_dedupe_key,
    parse_iso_date,
    serialize_task,
    sync_overdue_statuses,
    sync_tasks_from_analysis,
)

router = APIRouter(prefix="/api/v1/tasks", tags=["Tasks"])


class TaskCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=4000)
    assignee: str | None = Field(default=None, max_length=160)
    organization: str | None = Field(default=None, max_length=160)
    project: str | None = Field(default=None, max_length=160)
    due_date: str | None = Field(default=None, max_length=30)
    due_date_text: str | None = Field(default=None, max_length=120)
    priority: str = Field(default="medium")
    status: str = Field(default="pending")
    document_id: str | None = Field(default=None, max_length=36)


class TaskUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    assignee: str | None = Field(default=None, max_length=160)
    organization: str | None = Field(default=None, max_length=160)
    project: str | None = Field(default=None, max_length=160)
    due_date: str | None = Field(default=None, max_length=30)
    due_date_text: str | None = Field(default=None, max_length=120)
    priority: str | None = None
    status: str | None = None
    document_id: str | None = Field(default=None, max_length=36)


def _filename_map(db: Session) -> dict[str, str]:
    rows = db.execute(select(Document.id, Document.filename)).all()
    return {row[0]: row[1] for row in rows}


def _validate_priority(priority: str) -> str:
    value = priority.strip().lower()
    if value not in VALID_PRIORITIES:
        raise HTTPException(
            status_code=422,
            detail=f"Priority must be one of: {', '.join(sorted(VALID_PRIORITIES))}.",
        )
    return value


def _validate_status(status_val: str) -> str:
    value = status_val.strip().lower().replace(" ", "_")
    if value not in VALID_STATUSES:
        raise HTTPException(
            status_code=422,
            detail=f"Status must be one of: {', '.join(sorted(VALID_STATUSES))}.",
        )
    return value


@router.get("")
def list_tasks(
    search: str = Query(default="", max_length=255),
    status: str = Query(default=""),
    priority: str = Query(default=""),
    document_id: str = Query(default=""),
    due: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    sync_overdue_statuses(db)
    statement = select(Task)

    if search.strip():
        pattern = f"%{search.strip()}%"
        statement = statement.where(
            or_(
                Task.title.ilike(pattern),
                Task.description.ilike(pattern),
                Task.assignee.ilike(pattern),
                Task.organization.ilike(pattern),
                Task.project.ilike(pattern),
            )
        )
    if priority.strip():
        statement = statement.where(Task.priority == priority.strip().lower())
    if document_id.strip():
        statement = statement.where(Task.document_id == document_id.strip())
    if status.strip():
        normalized = status.strip().lower().replace(" ", "_")
        if normalized in VALID_STATUSES:
            statement = statement.where(Task.status == normalized)

    today = date.today()
    if due == "upcoming":
        statement = statement.where(
            Task.status != "completed",
            Task.due_date.is_not(None),
            Task.due_date >= today,
            Task.due_date <= today + timedelta(days=30),
        )
    elif due == "overdue":
        statement = statement.where(
            Task.status != "completed",
            Task.due_date.is_not(None),
            Task.due_date < today,
        )
    elif due == "week":
        statement = statement.where(
            Task.status != "completed",
            Task.due_date.is_not(None),
            Task.due_date >= today,
            Task.due_date <= today + timedelta(days=7),
        )

    all_tasks = db.scalars(
        statement.order_by(Task.due_date.asc().nullslast(), Task.updated_at.desc())
    ).all()
    page = all_tasks[offset : offset + limit]
    files = _filename_map(db)

    # Global counts for summary pills
    every_task = db.scalars(select(Task)).all()
    status_counts = {"pending": 0, "in_progress": 0, "completed": 0, "overdue": 0}
    priority_counts = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    for t in every_task:
        st = effective_status(t, today)
        status_counts[st] = status_counts.get(st, 0) + 1
        priority_counts[t.priority] = priority_counts.get(t.priority, 0) + 1

    return {
        "tasks": [serialize_task(task, files) for task in page],
        "total": len(all_tasks),
        "all_total": len(every_task),
        "status_counts": status_counts,
        "priority_counts": priority_counts,
    }


@router.get("/upcoming")
def upcoming_tasks(
    days: int = Query(default=14, ge=1, le=90),
    db: Session = Depends(get_db),
):
    sync_overdue_statuses(db)
    today = date.today()
    horizon = today + timedelta(days=days)
    tasks = db.scalars(
        select(Task)
        .where(
            Task.status != "completed",
            Task.due_date.is_not(None),
            Task.due_date <= horizon,
        )
        .order_by(Task.due_date.asc())
    ).all()
    files = _filename_map(db)
    overdue = [serialize_task(t, files) for t in tasks if t.due_date and t.due_date < today]
    upcoming = [serialize_task(t, files) for t in tasks if t.due_date and t.due_date >= today]
    return {
        "overdue": overdue,
        "upcoming": upcoming,
        "reminder_count": len(overdue) + len(upcoming),
    }


@router.post("/extract")
def extract_all_tasks(db: Session = Depends(get_db)):
    result = extract_tasks_for_all_documents(db)
    log_activity(
        db,
        "tasks_extracted",
        "Extracted tasks from documents",
        f"Created {result['created']}, updated {result['updated']}, skipped {result['skipped']}",
        metadata=result,
        commit=True,
    )
    return {"success": True, **result}


@router.post("/extract/{document_id}")
def extract_document_tasks(document_id: str, db: Session = Depends(get_db)):
    document = db.get(Document, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found.")
    analysis_row = db.get(DocumentAnalysis, document_id)
    if not analysis_row:
        raise HTTPException(
            status_code=404,
            detail="No NLP analysis found for this document yet.",
        )
    result = sync_tasks_from_analysis(db, document, analysis_row.analysis or {})
    sync_graph_for_document(db, document, analysis_row.analysis or {})
    log_activity(
        db,
        "tasks_extracted",
        f"Extracted tasks from {document.filename}",
        f"Created {result['created']}, updated {result['updated']}, skipped {result['skipped']}",
        document_id=document.id,
        commit=True,
    )
    return {"success": True, "document_id": document_id, **result}


@router.post("", status_code=201)
def create_task(request: TaskCreateRequest, db: Session = Depends(get_db)):
    priority = _validate_priority(request.priority)
    status_val = _validate_status(request.status)
    parsed_due = parse_iso_date(request.due_date)
    if request.due_date and request.due_date.strip() and not parsed_due:
        raise HTTPException(status_code=422, detail="due_date must be YYYY-MM-DD.")
    if request.document_id and not db.get(Document, request.document_id):
        raise HTTPException(status_code=404, detail="Referenced document not found.")

    if status_val in ("pending", "in_progress") and parsed_due and parsed_due < date.today():
        status_val = "overdue"

    now = datetime.now(timezone.utc)
    task = Task(
        id=str(uuid4()),
        document_id=request.document_id or None,
        dedupe_key=make_task_dedupe_key(request.document_id, f"{request.title}:{now.timestamp()}"),
        title=request.title.strip(),
        description=request.description.strip(),
        assignee=(request.assignee or "").strip() or None,
        organization=(request.organization or "").strip() or None,
        project=(request.project or "").strip() or None,
        due_date=parsed_due,
        due_date_text=(request.due_date_text or "").strip() or (parsed_due.isoformat() if parsed_due else None),
        priority=priority,
        status=status_val,
        source_type="manual",
        is_manually_edited=True,
        created_at=now,
        updated_at=now,
    )
    db.add(task)
    log_activity(db, "task_created", f"Task created: {task.title}", document_id=task.document_id)
    db.commit()
    return serialize_task(task, _filename_map(db))


@router.get("/{task_id}")
def get_task(task_id: str, db: Session = Depends(get_db)):
    task = db.get(Task, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found.")
    return serialize_task(task, _filename_map(db))


@router.patch("/{task_id}")
def update_task(task_id: str, request: TaskUpdateRequest, db: Session = Depends(get_db)):
    task = db.get(Task, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found.")

    fields_set = request.model_fields_set
    if "title" in fields_set and request.title is not None:
        task.title = request.title.strip()
    if "description" in fields_set and request.description is not None:
        task.description = request.description.strip()
    if "assignee" in fields_set:
        task.assignee = (request.assignee or "").strip() or None
    if "organization" in fields_set:
        task.organization = (request.organization or "").strip() or None
    if "project" in fields_set:
        task.project = (request.project or "").strip() or None
    if "due_date" in fields_set:
        if request.due_date and request.due_date.strip():
            parsed = parse_iso_date(request.due_date)
            if not parsed:
                raise HTTPException(status_code=422, detail="due_date must be YYYY-MM-DD.")
            task.due_date = parsed
            if "due_date_text" not in fields_set:
                task.due_date_text = parsed.isoformat()
        else:
            task.due_date = None
    if "due_date_text" in fields_set:
        task.due_date_text = (request.due_date_text or "").strip() or None
    if "priority" in fields_set and request.priority is not None:
        task.priority = _validate_priority(request.priority)
    if "status" in fields_set and request.status is not None:
        task.status = _validate_status(request.status)
    if "document_id" in fields_set:
        if request.document_id and not db.get(Document, request.document_id):
            raise HTTPException(status_code=404, detail="Referenced document not found.")
        task.document_id = request.document_id or None

    task.is_manually_edited = True
    task.updated_at = datetime.now(timezone.utc)
    log_activity(db, "task_updated", f"Task updated: {task.title}", f"Status: {task.status}", task.document_id)
    db.commit()
    return serialize_task(task, _filename_map(db))


@router.delete("/{task_id}")
def delete_task(task_id: str, db: Session = Depends(get_db)):
    task = db.get(Task, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found.")
    title = task.title
    db.delete(task)
    log_activity(db, "task_deleted", f"Task deleted: {title}")
    db.commit()
    return {"success": True, "task_id": task_id}

from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.activity import ActivityLog
from app.models.document import Document, DocumentAnalysis
from app.models.graph import Entity, EntityRelationship
from app.models.summary import DocumentSummary
from app.models.task import Task
from app.services.task_service import effective_status, serialize_task, sync_overdue_statuses

router = APIRouter(prefix="/api/v1/dashboard", tags=["Dashboard"])


@router.get("/stats")
def dashboard_stats(
    days: int = Query(default=0, ge=0, le=365),
    db: Session = Depends(get_db),
):
    sync_overdue_statuses(db)
    today = date.today()
    cutoff = datetime.now(timezone.utc) - timedelta(days=days) if days > 0 else None

    doc_stmt = select(Document)
    if cutoff:
        doc_stmt = doc_stmt.where(
            (Document.uploaded_at >= cutoff) | (Document.uploaded_at.is_(None))
        )
    documents = db.scalars(doc_stmt.order_by(Document.uploaded_at.desc().nullslast())).all()
    all_documents = db.scalars(select(Document)).all()
    filename_map = {d.id: d.filename for d in all_documents}

    doc_status_counts = {"indexed": 0, "processing": 0, "failed": 0, "deleting": 0}
    for doc in documents:
        doc_status_counts[doc.processing_status] = doc_status_counts.get(doc.processing_status, 0) + 1

    # Upload activity by date (last 14 days or selected range)
    timeline_days = min(days if days > 0 else 14, 30)
    upload_activity: dict[str, int] = {}
    for offset in range(timeline_days - 1, -1, -1):
        day_key = (today - timedelta(days=offset)).isoformat()
        upload_activity[day_key] = 0
    for doc in all_documents:
        if doc.uploaded_at:
            day_key = doc.uploaded_at.date().isoformat()
            if day_key in upload_activity:
                upload_activity[day_key] += 1

    # Tasks stats
    tasks = db.scalars(select(Task)).all()
    task_status_counts = {"pending": 0, "in_progress": 0, "completed": 0, "overdue": 0}
    task_priority_counts = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    upcoming_list = []

    for task in tasks:
        st = effective_status(task, today)
        task_status_counts[st] = task_status_counts.get(st, 0) + 1
        task_priority_counts[task.priority] = task_priority_counts.get(task.priority, 0) + 1
        if st != "completed" and task.due_date and task.due_date <= today + timedelta(days=30):
            upcoming_list.append(serialize_task(task, filename_map))
    upcoming_list.sort(key=lambda t: t["due_date"] or "9999-99-99")

    # Entity stats
    entity_rows = db.execute(
        select(Entity.entity_type, func.count()).group_by(Entity.entity_type)
    ).all()
    entity_distribution = {row[0]: row[1] for row in entity_rows}
    total_entities = sum(entity_distribution.values())
    total_relationships = db.scalar(select(func.count()).select_from(EntityRelationship)) or 0

    # Summaries stats
    summary_rows = db.execute(
        select(DocumentSummary.status, func.count()).group_by(DocumentSummary.status)
    ).all()
    summary_counts = {row[0]: row[1] for row in summary_rows}

    # Financial values extracted from document analyses
    analyses = db.execute(
        select(DocumentAnalysis, Document.filename)
        .join(Document, Document.id == DocumentAnalysis.document_id)
    ).all()
    financial_values = []
    for analysis_row, filename in analyses:
        for item in (analysis_row.analysis or {}).get("money") or []:
            text_val = str(item.get("text") or "").strip()
            if text_val:
                financial_values.append(
                    {
                        "text": text_val,
                        "context": str(item.get("context") or "")[:200],
                        "document_id": analysis_row.document_id,
                        "filename": filename,
                    }
                )

    recent_uploads = [
        {
            "id": d.id,
            "filename": d.filename,
            "file_type": d.file_type,
            "file_size": d.file_size,
            "processing_status": d.processing_status,
            "summary_status": d.summary_status or "pending",
            "chunk_count": d.chunk_count,
            "uploaded_at": d.uploaded_at.isoformat() if d.uploaded_at else None,
        }
        for d in all_documents[:6]
    ]

    recent_activity = db.scalars(
        select(ActivityLog).order_by(ActivityLog.created_at.desc()).limit(15)
    ).all()

    return {
        "documents": {
            "total": len(documents),
            "all_total": len(all_documents),
            "indexed": doc_status_counts.get("indexed", 0),
            "processing": doc_status_counts.get("processing", 0),
            "failed": doc_status_counts.get("failed", 0),
            "status_counts": doc_status_counts,
        },
        "tasks": {
            "total": len(tasks),
            "pending": task_status_counts.get("pending", 0),
            "in_progress": task_status_counts.get("in_progress", 0),
            "completed": task_status_counts.get("completed", 0),
            "overdue": task_status_counts.get("overdue", 0),
            "status_counts": task_status_counts,
            "priority_counts": task_priority_counts,
            "upcoming_deadlines": upcoming_list[:8],
        },
        "entities": {
            "total": total_entities,
            "relationships": total_relationships,
            "distribution": entity_distribution,
        },
        "summaries": {
            "completed": summary_counts.get("completed", 0),
            "pending": summary_counts.get("pending", 0),
            "failed": summary_counts.get("failed", 0) + summary_counts.get("unavailable", 0),
        },
        "financial": {
            "count": len(financial_values),
            "values": financial_values[:12],
        },
        "upload_activity": [
            {"date": day, "count": count}
            for day, count in upload_activity.items()
        ],
        "recent_uploads": recent_uploads,
        "recent_activity": [
            {
                "id": a.id,
                "event_type": a.event_type,
                "title": a.title,
                "detail": a.detail,
                "document_id": a.document_id,
                "created_at": a.created_at.isoformat() if a.created_at else None,
            }
            for a in recent_activity
        ],
    }


@router.get("/activity")
def list_activity(
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(ActivityLog).order_by(ActivityLog.created_at.desc()).limit(limit)
    ).all()
    return {
        "activity": [
            {
                "id": a.id,
                "event_type": a.event_type,
                "title": a.title,
                "detail": a.detail,
                "document_id": a.document_id,
                "created_at": a.created_at.isoformat() if a.created_at else None,
            }
            for a in rows
        ]
    }

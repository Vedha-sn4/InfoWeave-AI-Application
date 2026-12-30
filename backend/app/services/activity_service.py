from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy.orm import Session

from app.models.activity import ActivityLog


def log_activity(
    db: Session,
    event_type: str,
    title: str,
    detail: str = "",
    document_id: str | None = None,
    metadata: dict | None = None,
    commit: bool = False,
) -> ActivityLog:
    entry = ActivityLog(
        id=str(uuid4()),
        event_type=event_type[:60],
        title=title[:300],
        detail=(detail or "")[:1000],
        document_id=document_id,
        metadata_json=metadata or {},
        created_at=datetime.now(timezone.utc),
    )
    db.add(entry)
    if commit:
        db.commit()
    return entry

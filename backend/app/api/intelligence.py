import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.document import Document, DocumentAnalysis
from app.services.knowledge_graph_service import sync_graph_for_document
from app.services.task_service import sync_tasks_from_analysis


router = APIRouter(prefix="/api/v1/intelligence", tags=["Intelligence"])
logger = logging.getLogger(__name__)


class AnalysisSaveRequest(BaseModel):
    document_id: str = Field(min_length=1, max_length=36)
    analysis: dict


@router.get("")
def list_intelligence(db: Session = Depends(get_db)):
    rows = db.execute(
        select(DocumentAnalysis, Document.filename, Document.uploaded_at)
        .join(Document, Document.id == DocumentAnalysis.document_id)
        .order_by(Document.uploaded_at.desc().nullslast())
    ).all()
    return {
        "items": [
            {
                "document_id": analysis.document_id,
                "filename": filename,
                "uploaded_at": uploaded_at.isoformat() if uploaded_at else None,
                "analyzed_at": analysis.updated_at.isoformat(),
                "analysis": analysis.analysis,
            }
            for analysis, filename, uploaded_at in rows
        ]
    }


@router.put("")
def save_intelligence(
    request: AnalysisSaveRequest,
    db: Session = Depends(get_db),
):
    document = db.get(Document, request.document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found.")
    entry = db.get(DocumentAnalysis, request.document_id)
    if entry:
        entry.analysis = request.analysis
        entry.updated_at = datetime.now(timezone.utc)
    else:
        db.add(
            DocumentAnalysis(
                document_id=request.document_id,
                analysis=request.analysis,
                updated_at=datetime.now(timezone.utc),
            )
        )
    db.commit()

    # Keep Tasks and Knowledge Graph synchronized automatically (never fails save)
    tasks_sync = None
    graph_sync = None
    try:
        tasks_sync = sync_tasks_from_analysis(db, document, request.analysis)
    except Exception:
        db.rollback()
        logger.exception("Task sync failed for document %s", document.id)
    try:
        graph_sync = sync_graph_for_document(db, document, request.analysis)
    except Exception:
        db.rollback()
        logger.exception("Graph sync failed for document %s", document.id)

    return {
        "success": True,
        "document_id": request.document_id,
        "tasks_sync": tasks_sync,
        "graph_sync": graph_sync,
    }

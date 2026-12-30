from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.document import Document
from app.models.summary import DocumentSummary
from app.services.summary_service import generate_and_store_summary, serialize_summary

router = APIRouter(prefix="/api/v1/documents", tags=["Summaries"])


@router.get("/{document_id}/summary")
def get_document_summary(document_id: str, db: Session = Depends(get_db)):
    document = db.get(Document, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found.")
    summary = db.get(DocumentSummary, document_id)
    return {
        "success": True,
        "filename": document.filename,
        "summary": serialize_summary(summary, document_id),
    }


@router.post("/{document_id}/summary/regenerate")
async def regenerate_document_summary(document_id: str, db: Session = Depends(get_db)):
    document = db.get(Document, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found.")
    summary = await generate_and_store_summary(db, document, force=True)
    return {
        "success": summary.status == "completed",
        "filename": document.filename,
        "summary": serialize_summary(summary, document_id),
    }

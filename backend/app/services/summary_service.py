import logging
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.document import Document, DocumentAnalysis
from app.models.summary import DocumentSummary
from app.services.activity_service import log_activity
from app.services.llm_processor import summarize_document_text
from app.services.task_service import sync_tasks_from_analysis
from app.services.vector_store import get_document_chunks

logger = logging.getLogger(__name__)


def serialize_summary(summary: DocumentSummary | None, document_id: str) -> dict:
    if not summary:
        return {
            "document_id": document_id,
            "status": "pending",
            "short_summary": "",
            "detailed_summary": "",
            "key_takeaways": [],
            "people": [],
            "organizations": [],
            "important_dates": [],
            "action_items": [],
            "financial_info": [],
            "model_name": settings.ollama_model,
            "error_message": None,
            "updated_at": None,
        }
    return {
        "document_id": summary.document_id,
        "status": summary.status,
        "short_summary": summary.short_summary,
        "detailed_summary": summary.detailed_summary,
        "key_takeaways": summary.key_takeaways or [],
        "people": summary.people or [],
        "organizations": summary.organizations or [],
        "important_dates": summary.important_dates or [],
        "action_items": summary.action_items or [],
        "financial_info": summary.financial_info or [],
        "model_name": summary.model_name,
        "error_message": summary.error_message,
        "updated_at": summary.updated_at.isoformat() if summary.updated_at else None,
    }


def _merge_unique(first: list[str], second: list[str]) -> list[str]:
    seen = set()
    out = []
    for item in [*first, *second]:
        clean = str(item).strip()
        if not clean:
            continue
        key = clean.casefold()
        if key not in seen:
            seen.add(key)
            out.append(clean)
    return out[:25]


def get_document_source_text(document_id: str) -> str:
    """Reconstruct document text from existing Qdrant chunks without re-uploading."""
    chunks = get_document_chunks(document_id)
    if not chunks:
        return ""
    return "\n\n".join(str(c.get("text") or "").strip() for c in chunks if c.get("text")).strip()


async def generate_and_store_summary(
    db: Session,
    document: Document,
    text: str | None = None,
    force: bool = False,
) -> DocumentSummary:
    """
    Generate and persist a structured document summary using local Ollama.
    Enriches lists conservatively with existing NLP analysis (never fabricating facts).
    Fails gracefully without affecting document indexing status.
    """
    existing = db.get(DocumentSummary, document.id)
    if existing and existing.status == "completed" and not force:
        return existing

    now = datetime.now(timezone.utc)
    if not existing:
        existing = DocumentSummary(
            document_id=document.id,
            status="processing",
            created_at=now,
            updated_at=now,
        )
        db.add(existing)
    else:
        existing.status = "processing"
        existing.error_message = None
        existing.updated_at = now

    document.summary_status = "processing"
    db.commit()

    source_text = (text or "").strip() or get_document_source_text(document.id)
    if not source_text:
        existing.status = "failed"
        existing.error_message = "No indexed text available to summarize for this document."
        existing.updated_at = datetime.now(timezone.utc)
        document.summary_status = "failed"
        log_activity(db, "summary_failed", f"Summary failed: {document.filename}", existing.error_message, document.id)
        db.commit()
        return existing

    try:
        result = await summarize_document_text(source_text, document.filename)

        # Conservatively merge verified NLP extraction entities/dates/money
        analysis_row = db.get(DocumentAnalysis, document.id)
        analysis = analysis_row.analysis if analysis_row else {}
        nlp_people = [
            e["text"]
            for e in (analysis.get("entities") or [])
            if str(e.get("label", "")).upper() in ("PERSON", "PER") and e.get("text")
        ]
        nlp_orgs = [
            e["text"]
            for e in (analysis.get("entities") or [])
            if str(e.get("label", "")).upper() == "ORG" and e.get("text")
        ]
        nlp_dates = [d["text"] for d in (analysis.get("dates") or []) if d.get("text")]
        nlp_money = [m["text"] for m in (analysis.get("money") or []) if m.get("text")]

        existing.status = "completed"
        existing.short_summary = result["short_summary"]
        existing.detailed_summary = result["detailed_summary"]
        existing.key_takeaways = result["key_takeaways"]
        existing.people = _merge_unique(result["people"], nlp_people)
        existing.organizations = _merge_unique(result["organizations"], nlp_orgs)
        existing.important_dates = _merge_unique(result["important_dates"], nlp_dates)
        existing.action_items = result["action_items"]
        existing.financial_info = _merge_unique(result["financial_info"], nlp_money)
        existing.model_name = result["model_name"]
        existing.error_message = None
        existing.updated_at = datetime.now(timezone.utc)
        document.summary_status = "completed"

        log_activity(
            db,
            "summary_generated",
            f"Summary generated: {document.filename}",
            existing.short_summary[:240],
            document.id,
        )
        db.commit()

        # Sync action items conservatively to tasks (deduped, preserving manual edits)
        if existing.action_items:
            try:
                sync_tasks_from_analysis(db, document, analysis, extra_action_items=existing.action_items)
            except Exception:
                logger.exception("Could not sync summary action items to tasks for %s", document.id)

    except RuntimeError as exc:
        existing.status = "unavailable" if "connect to Ollama" in str(exc) else "failed"
        existing.error_message = str(exc)
        existing.updated_at = datetime.now(timezone.utc)
        document.summary_status = existing.status
        log_activity(
            db,
            "summary_failed",
            f"Summary unavailable: {document.filename}",
            str(exc),
            document.id,
        )
        db.commit()
    except Exception as exc:
        logger.exception("Document summarization failed for %s", document.id)
        existing.status = "failed"
        existing.error_message = f"Summarization failed: {exc}"
        existing.updated_at = datetime.now(timezone.utc)
        document.summary_status = "failed"
        log_activity(
            db,
            "summary_failed",
            f"Summary failed: {document.filename}",
            str(exc),
            document.id,
        )
        db.commit()

    return existing

import hashlib
import logging
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.database import get_db
from app.models.document import Document
from app.schemas.knowledge import KnowledgeSearchRequest
from app.services.activity_service import log_activity
from app.services.document_processor import extract_pages, extract_text
from app.services.embedding_processor import embed_text
from app.services.knowledge_processor import prepare_document_for_search
from app.services.summary_service import generate_and_store_summary
from app.services.vector_store import (
    delete_document_chunks,
    get_collection_info,
    search_similar_chunks,
    store_chunks,
)


router = APIRouter(
    prefix="/api/v1/knowledge",
    tags=["Knowledge Base"],
)
logger = logging.getLogger(__name__)


async def _background_summarize(bind, document_id: str, extracted_text: str) -> None:
    """Run local Ollama summarization in the background without blocking upload."""
    try:
        local_session = sessionmaker(bind=bind, autoflush=False, expire_on_commit=False)
        with local_session() as session:
            document = session.get(Document, document_id)
            if not document:
                return
            await generate_and_store_summary(session, document, text=extracted_text, force=False)
    except Exception:
        logger.exception("Background summarization failed for document %s", document_id)


@router.post("/index")
async def index_document(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    auto_summarize: bool = True,
    db: Session = Depends(get_db),
):
    if not file.filename:
        raise HTTPException(
            status_code=400,
            detail="No filename provided.",
        )

    try:
        file_content = await file.read()
        filename = Path(file.filename).name
        content_hash = hashlib.sha256(file_content).hexdigest()

        extracted_text = extract_text(filename, file_content)
        pages = None
        page_count = None
        try:
            extracted_pages = extract_pages(filename, file_content)
            if extracted_pages and any(p.get("page_number") is not None for p in extracted_pages):
                pages = extracted_pages
                page_count = len(extracted_pages)
        except Exception:
            pages = None

        try:
            processed = prepare_document_for_search(extracted_text, pages=pages)
        except TypeError:
            # Backward compatibility for tests/mocks with single-argument signature
            processed = prepare_document_for_search(extracted_text)

        existing = db.scalar(
            select(Document).where(Document.content_hash == content_hash)
        )
        if existing and existing.processing_status == "indexed":
            return {
                "success": True,
                "message": "Document was already indexed.",
                "document_id": existing.id,
                "filename": existing.filename,
                "characters_extracted": len(extracted_text),
                "total_chunks": existing.chunk_count,
                "embedding_dimension": processed["embedding_dimension"],
                "stored_chunks": existing.chunk_count,
                "already_indexed": True,
                "summary_status": existing.summary_status or "pending",
            }
        if existing and existing.processing_status in {"processing", "deleting"}:
            raise HTTPException(
                status_code=409,
                detail="This document is already being processed.",
            )

        document = existing or Document(
            id=str(uuid4()),
            filename=filename,
            file_type=Path(filename).suffix.lstrip(".").lower(),
            file_size=len(file_content),
            uploaded_at=datetime.now(timezone.utc),
            content_hash=content_hash,
        )
        document.filename = filename
        document.file_type = Path(filename).suffix.lstrip(".").lower()
        document.file_size = len(file_content)
        if document.uploaded_at is None:
            document.uploaded_at = datetime.now(timezone.utc)
        document.processing_status = "processing"
        document.chunk_count = processed["total_chunks"]
        document.page_count = page_count
        document.error_message = None
        if not document.summary_status:
            document.summary_status = "pending"
        db.add(document)

        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            duplicate = db.scalar(
                select(Document).where(Document.content_hash == content_hash)
            )
            if duplicate and duplicate.processing_status == "indexed":
                return {
                    "success": True,
                    "message": "Document was already indexed.",
                    "document_id": duplicate.id,
                    "filename": duplicate.filename,
                    "characters_extracted": len(extracted_text),
                    "total_chunks": duplicate.chunk_count,
                    "embedding_dimension": processed["embedding_dimension"],
                    "stored_chunks": duplicate.chunk_count,
                    "already_indexed": True,
                    "summary_status": duplicate.summary_status or "pending",
                }
            raise HTTPException(
                status_code=409,
                detail="This document is already being processed.",
            )

        try:
            storage_result = store_chunks(
                document_id=document.id,
                filename=filename,
                chunks=processed["chunks"],
            )
            if storage_result["stored_chunks"] != processed["total_chunks"]:
                raise RuntimeError("Not all document chunks were stored.")
            document.processing_status = "indexed"
            document.chunk_count = storage_result["stored_chunks"]
            document.summary_status = "pending" if auto_summarize else (document.summary_status or "pending")
            log_activity(
                db,
                "document_indexed",
                f"Document indexed: {filename}",
                f"{storage_result['stored_chunks']} passages stored",
                document_id=document.id,
            )
            db.commit()
        except Exception as error:
            db.rollback()
            try:
                delete_document_chunks(document.id)
            except Exception:
                logger.exception(
                    "Could not roll back Qdrant vectors for document %s",
                    document.id,
                )

            failed_document = db.get(Document, document.id)
            if failed_document:
                failed_document.processing_status = "failed"
                failed_document.error_message = str(error)[:500]
                log_activity(
                    db,
                    "document_failed",
                    f"Indexing failed: {filename}",
                    str(error)[:240],
                    document_id=failed_document.id,
                )
                db.commit()
            logger.exception("Document indexing failed")
            raise HTTPException(
                status_code=500,
                detail="Document indexing failed. Check backend logs.",
            ) from error

        # Schedule automatic summarization safely in background so indexing never fails if Ollama is down
        if auto_summarize:
            background_tasks.add_task(_background_summarize, db.get_bind(), document.id, extracted_text)

        return {
            "success": True,
            "message": "Document indexed successfully.",
            "document_id": document.id,
            "filename": filename,
            "characters_extracted": len(extracted_text),
            "total_chunks": processed["total_chunks"],
            "page_count": page_count,
            "embedding_dimension": processed["embedding_dimension"],
            "stored_chunks": storage_result["stored_chunks"],
            "summary_status": "pending",
        }

    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    except HTTPException:
        raise

    except Exception:
        logger.exception("Document indexing failed")
        raise HTTPException(
            status_code=500,
            detail="Document indexing failed. Check backend logs.",
        )

    finally:
        await file.close()


@router.post("/search")
async def search_knowledge(request: KnowledgeSearchRequest):
    try:
        query_embedding = embed_text(request.query)

        matches = search_similar_chunks(
            query_embedding=query_embedding,
            top_k=request.top_k,
        )

        return {
            "success": True,
            "query": request.query,
            "results_count": len(matches),
            "results": matches,
        }

    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    except Exception:
        logger.exception("Knowledge search failed")
        raise HTTPException(
            status_code=500,
            detail="Knowledge search failed. Check backend logs.",
        )


@router.get("/status")
async def knowledge_status():
    try:
        return {
            "success": True,
            **get_collection_info(),
        }

    except Exception:
        logger.exception("Could not retrieve knowledge base status")
        raise HTTPException(
            status_code=500,
            detail="Could not retrieve knowledge base status.",
        )

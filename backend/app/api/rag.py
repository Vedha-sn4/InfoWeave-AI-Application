import logging

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.conversation import ChatMessage
from app.schemas.rag import RAGRequest
from app.services.rag_processor import answer_document_question


router = APIRouter(
    prefix="/api/v1/rag",
    tags=["RAG Question Answering"],
)
logger = logging.getLogger(__name__)


@router.post("/ask")
async def ask_question(
    request: RAGRequest,
    db: Session = Depends(get_db),
):
    try:
        history = None
        if request.conversation_id:
            recent = db.scalars(
                select(ChatMessage)
                .where(
                    ChatMessage.conversation_id == request.conversation_id,
                    ChatMessage.is_error.is_(False),
                )
                .order_by(ChatMessage.created_at.desc())
                .limit(6)
            ).all()
            history = [{"role": m.role, "content": m.content} for m in reversed(recent)]

        result = await answer_document_question(
            question=request.question,
            top_k=request.top_k,
            document_ids=request.document_ids,
            conversation_history=history,
        )

        return result

    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    except RuntimeError as error:
        raise HTTPException(
            status_code=503,
            detail=str(error),
        )

    except Exception:
        logger.exception("Question answering failed")
        raise HTTPException(
            status_code=500,
            detail="Question answering failed. Check backend logs.",
        )

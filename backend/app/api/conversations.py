from datetime import datetime, timezone
import logging
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.conversation import ChatMessage, Conversation
from app.services.activity_service import log_activity
from app.services.rag_processor import answer_document_question

router = APIRouter(prefix="/api/v1/conversations", tags=["Conversations"])
logger = logging.getLogger(__name__)


class ConversationCreateRequest(BaseModel):
    title: str = Field(default="New conversation", max_length=200)
    document_ids: list[str] = Field(default_factory=list)


class ConversationUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    document_ids: list[str] | None = None


class ConversationMessageRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=5, ge=1, le=10)
    document_ids: list[str] | None = None


def _serialize_conversation(conv: Conversation, message_count: int = 0) -> dict:
    return {
        "id": conv.id,
        "title": conv.title,
        "document_ids": conv.document_ids or [],
        "message_count": message_count,
        "created_at": conv.created_at.isoformat() if conv.created_at else None,
        "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
    }


def _serialize_message(msg: ChatMessage) -> dict:
    return {
        "id": msg.id,
        "conversation_id": msg.conversation_id,
        "role": msg.role,
        "content": msg.content,
        "sources": msg.sources or [],
        "is_error": msg.is_error,
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
    }


@router.get("")
def list_conversations(db: Session = Depends(get_db)):
    conversations = db.scalars(
        select(Conversation).order_by(Conversation.updated_at.desc())
    ).all()
    counts = dict(
        db.execute(
            select(ChatMessage.conversation_id, func.count())
            .group_by(ChatMessage.conversation_id)
        ).all()
    )
    return {
        "conversations": [
            _serialize_conversation(conv, counts.get(conv.id, 0))
            for conv in conversations
        ],
        "total": len(conversations),
    }


@router.post("", status_code=201)
def create_conversation(
    request: ConversationCreateRequest,
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    conv = Conversation(
        id=str(uuid4()),
        title=request.title.strip() or "New conversation",
        document_ids=[d.strip() for d in request.document_ids if d.strip()],
        created_at=now,
        updated_at=now,
    )
    db.add(conv)
    log_activity(db, "conversation_created", f"Conversation started: {conv.title}")
    db.commit()
    return _serialize_conversation(conv, 0)


@router.get("/{conversation_id}")
def get_conversation(conversation_id: str, db: Session = Depends(get_db)):
    conv = db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    messages = db.scalars(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conversation_id)
        .order_by(ChatMessage.created_at.asc())
    ).all()
    return {
        **_serialize_conversation(conv, len(messages)),
        "messages": [_serialize_message(m) for m in messages],
    }


@router.patch("/{conversation_id}")
def update_conversation(
    conversation_id: str,
    request: ConversationUpdateRequest,
    db: Session = Depends(get_db),
):
    conv = db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if request.title is not None:
        conv.title = request.title.strip()
    if request.document_ids is not None:
        conv.document_ids = [d.strip() for d in request.document_ids if d.strip()]
    conv.updated_at = datetime.now(timezone.utc)
    db.commit()
    count = db.scalar(
        select(func.count()).select_from(ChatMessage).where(ChatMessage.conversation_id == conv.id)
    ) or 0
    return _serialize_conversation(conv, count)


@router.delete("/{conversation_id}")
def delete_conversation(conversation_id: str, db: Session = Depends(get_db)):
    conv = db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    db.delete(conv)
    db.commit()
    return {"success": True, "conversation_id": conversation_id}


@router.post("/{conversation_id}/messages")
async def post_conversation_message(
    conversation_id: str,
    request: ConversationMessageRequest,
    db: Session = Depends(get_db),
):
    conv = db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")

    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    # Use explicit per-message document_ids if supplied, otherwise conversation scope
    selected_doc_ids = (
        request.document_ids
        if request.document_ids is not None
        else (conv.document_ids or None)
    )
    if request.document_ids is not None:
        conv.document_ids = [d.strip() for d in request.document_ids if d.strip()]

    # Fetch recent valid history for context before adding the new message
    recent_msgs = db.scalars(
        select(ChatMessage)
        .where(
            ChatMessage.conversation_id == conv.id,
            ChatMessage.is_error.is_(False),
        )
        .order_by(ChatMessage.created_at.desc())
        .limit(6)
    ).all()
    history = [
        {"role": m.role, "content": m.content}
        for m in reversed(recent_msgs)
    ]

    now = datetime.now(timezone.utc)
    user_msg = ChatMessage(
        id=str(uuid4()),
        conversation_id=conv.id,
        role="user",
        content=question,
        sources=[],
        is_error=False,
        created_at=now,
    )
    db.add(user_msg)
    if conv.title == "New conversation":
        conv.title = (question[:60] + "…") if len(question) > 60 else question
    conv.updated_at = now
    db.commit()

    try:
        result = await answer_document_question(
            question=question,
            top_k=request.top_k,
            document_ids=selected_doc_ids or None,
            conversation_history=history,
        )
        assistant_msg = ChatMessage(
            id=str(uuid4()),
            conversation_id=conv.id,
            role="assistant",
            content=result.get("answer") or "I couldn't find relevant information in your uploaded documents.",
            sources=result.get("sources") or [],
            is_error=False,
            created_at=datetime.now(timezone.utc),
        )
        conv.updated_at = assistant_msg.created_at
        db.add(assistant_msg)
        log_activity(
            db,
            "rag_question",
            f"Question asked: {question[:120]}",
            f"Consulted {len(result.get('documents_consulted') or [])} document(s)",
        )
        db.commit()
        return {
            "success": True,
            "conversation": _serialize_conversation(conv, len(history) + 2),
            "user_message": _serialize_message(user_msg),
            "assistant_message": _serialize_message(assistant_msg),
            "documents_consulted": result.get("documents_consulted") or [],
            "retrieved_chunks": result.get("retrieved_chunks") or 0,
        }
    except RuntimeError as error:
        error_msg = ChatMessage(
            id=str(uuid4()),
            conversation_id=conv.id,
            role="assistant",
            content=str(error),
            sources=[],
            is_error=True,
            created_at=datetime.now(timezone.utc),
        )
        db.add(error_msg)
        conv.updated_at = error_msg.created_at
        db.commit()
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:
        logger.exception("Conversation RAG error")
        raise HTTPException(
            status_code=500,
            detail="Question answering failed. Check backend logs.",
        ) from error

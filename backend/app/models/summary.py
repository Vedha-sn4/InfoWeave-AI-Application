from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Index, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class DocumentSummary(Base):
    __tablename__ = "document_summaries"
    __table_args__ = (Index("ix_document_summaries_status", "status"),)

    document_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("documents.id", ondelete="CASCADE"),
        primary_key=True,
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    short_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    detailed_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    key_takeaways: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    people: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    organizations: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    important_dates: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    action_items: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    financial_info: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    model_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )

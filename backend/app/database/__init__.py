from collections.abc import Generator
import logging

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import settings

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


engine_kwargs: dict = {"pool_pre_ping": True}
if settings.database_url.startswith("sqlite"):
    engine_kwargs = {"connect_args": {"check_same_thread": False}}

engine = create_engine(settings.database_url, **engine_kwargs)
SessionLocal = sessionmaker(
    bind=engine,
    autoflush=False,
    expire_on_commit=False,
)


def get_db() -> Generator[Session, None, None]:
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


def _ensure_column(table_name: str, column_name: str, ddl_type: str) -> None:
    """Safely add nullable/default columns to existing tables without data loss."""
    inspector = inspect(engine)
    if table_name not in inspector.get_table_names():
        return
    existing_columns = {col["name"] for col in inspector.get_columns(table_name)}
    if column_name in existing_columns:
        return
    statement = f"ALTER TABLE {table_name} ADD COLUMN {column_name} {ddl_type}"
    with engine.begin() as conn:
        conn.execute(text(statement))
    logger.info("Added column %s.%s", table_name, column_name)


def initialize_database() -> None:
    from app.models import (
        Account,
        AccountSession,
        ActivityLog,
        ChatMessage,
        Conversation,
        Document,
        DocumentAnalysis,
        DocumentSummary,
        Entity,
        EntityRelationship,
        Task,
    )

    Base.metadata.create_all(
        bind=engine,
        tables=[
            Document.__table__,
            DocumentAnalysis.__table__,
            DocumentSummary.__table__,
            Account.__table__,
            AccountSession.__table__,
            Conversation.__table__,
            ChatMessage.__table__,
            Task.__table__,
            Entity.__table__,
            EntityRelationship.__table__,
            ActivityLog.__table__,
        ],
    )

    # Non-destructive column migrations for existing documents table
    _ensure_column("documents", "page_count", "INTEGER")
    _ensure_column("documents", "summary_status", "VARCHAR(20) DEFAULT 'pending'")
    _ensure_column("documents", "error_message", "TEXT")

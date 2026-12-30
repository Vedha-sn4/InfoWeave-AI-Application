from contextlib import asynccontextmanager
import hmac
import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.api.account import router as account_router
from app.api.conversations import router as conversations_router
from app.api.dashboard import router as dashboard_router
from app.api.documents import router as documents_router
from app.api.graph import router as graph_router
from app.api.intelligence import router as intelligence_router
from app.api.knowledge import router as knowledge_router
from app.api.rag import router as rag_router
from app.api.summaries import router as summaries_router
from app.api.tasks import router as tasks_router
from app.core.config import settings
from app.database import SessionLocal, engine, initialize_database
from app.services.document_registry import sync_legacy_document_metadata
from app.services.llm_processor import check_ollama_health
from app.services.vector_store import get_collection_info

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    with SessionLocal() as session:
        sync_legacy_document_metadata(session)
    yield
    engine.dispose()


app = FastAPI(
    title=settings.app_name,
    description="Personal Information Intelligence Platform",
    version=settings.app_version,
    lifespan=lifespan,
)

# Optional shared API key protection for remote access via Cloudflare Tunnel
@app.middleware("http")
async def api_key_guard(request: Request, call_next):
    configured_key = (settings.api_access_key or "").strip()
    if (
        configured_key
        and request.method != "OPTIONS"
        and request.url.path.startswith("/api/v1/")
        and request.url.path != "/api/v1/health"
    ):
        provided = request.headers.get("X-API-Key", "")
        if not provided or not hmac.compare_digest(provided, configured_key):
            return JSONResponse(
                status_code=401,
                content={"detail": "Valid API access key required (X-API-Key)."},
            )
    return await call_next(request)


cors_kwargs: dict = {
    "allow_origins": settings.cors_origin_list,
    "allow_credentials": True,
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}
if settings.cors_origin_regex.strip():
    cors_kwargs["allow_origin_regex"] = settings.cors_origin_regex.strip()

app.add_middleware(CORSMiddleware, **cors_kwargs)


app.include_router(knowledge_router)
app.include_router(account_router)
app.include_router(intelligence_router)
app.include_router(documents_router)
app.include_router(summaries_router)
app.include_router(rag_router)
app.include_router(conversations_router)
app.include_router(tasks_router)
app.include_router(graph_router)
app.include_router(dashboard_router)


@app.get("/")
def home():
    return {
        "message": "Welcome to InfoWeave AI",
        "status": "running",
        "version": settings.app_version,
    }


@app.get("/api/v1/health")
async def health_check():
    db_ok = False
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    qdrant_info = None
    try:
        qdrant_info = get_collection_info()
    except Exception:
        qdrant_info = None

    ollama = await check_ollama_health()

    return {
        "application": settings.app_name,
        "backend": "healthy",
        "version": settings.app_version,
        "database": "connected" if db_ok else "unavailable",
        "qdrant": "connected" if qdrant_info else "unavailable",
        "qdrant_vectors": qdrant_info["vectors_count"] if qdrant_info else 0,
        "ollama": ollama,
        "auth_required": bool((settings.api_access_key or "").strip()),
    }

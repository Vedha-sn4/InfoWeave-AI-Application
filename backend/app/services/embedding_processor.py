import threading
from sentence_transformers import SentenceTransformer

from app.core.config import settings

MODEL_NAME = settings.embedding_model

_model_lock = threading.Lock()
_embedding_model = None


def get_embedding_model() -> SentenceTransformer:
    """Lazily load the embedding model once and reuse it to conserve RAM."""
    global _embedding_model
    if _embedding_model is None:
        with _model_lock:
            if _embedding_model is None:
                _embedding_model = SentenceTransformer(MODEL_NAME)
    return _embedding_model


def generate_embeddings(texts: list) -> list:
    """Convert text chunks into normalized 384-dimensional embeddings."""

    if not texts:
        raise ValueError("Text list cannot be empty.")

    if not all(isinstance(text, str) and text.strip() for text in texts):
        raise ValueError("Every input must be a non-empty string.")

    model = get_embedding_model()
    embeddings = model.encode(
        texts,
        convert_to_numpy=True,
        normalize_embeddings=True,
        show_progress_bar=False,
    )

    return embeddings.tolist()


def get_embedding_dimension() -> int:
    """Return the embedding vector dimension."""
    return get_embedding_model().get_sentence_embedding_dimension()


def embed_text(text: str) -> list:
    """Generate an embedding for a single text."""

    if not text or not text.strip():
        raise ValueError("Text cannot be empty.")

    return generate_embeddings([text])[0]

from app.services.chunking_processor import chunk_pages, chunk_text
from app.services.embedding_processor import MODEL_NAME, generate_embeddings


def prepare_document_for_search(
    text: str,
    pages: list[dict] | None = None,
) -> dict:
    """
    Chunk a document and generate a 384-dim embedding for every chunk.
    Preserves PDF page numbers when `pages` is provided.
    """

    if not text or not text.strip():
        raise ValueError("Document text cannot be empty.")

    if pages:
        chunks = chunk_pages(pages, chunk_size=1000, overlap=150)
    else:
        chunks = chunk_text(text, chunk_size=1000, overlap=150)

    chunk_texts = [chunk["text"] for chunk in chunks]
    embeddings = generate_embeddings(chunk_texts)

    processed_chunks = []
    for chunk, embedding in zip(chunks, embeddings):
        processed_chunks.append(
            {
                "chunk_id": chunk["chunk_id"],
                "text": chunk["text"],
                "character_count": chunk["character_count"],
                "page_number": chunk.get("page_number"),
                "embedding_dimension": len(embedding),
                "embedding": embedding,
            }
        )

    return {
        "success": True,
        "model": MODEL_NAME,
        "total_chunks": len(processed_chunks),
        "embedding_dimension": len(embeddings[0]) if embeddings else 0,
        "chunks": processed_chunks,
    }

from app.core.config import settings
from app.services.embedding_processor import embed_text
from app.services.llm_processor import generate_answer
from app.services.vector_store import search_similar_chunks


def _rank_and_diversify(matches: list[dict], top_k: int) -> list[dict]:
    """Rank chunks by relevance while avoiding a single doc crowding out others."""
    if len(matches) <= top_k:
        return matches

    sorted_matches = sorted(
        matches,
        key=lambda item: float(item.get("similarity_score") or 0.0),
        reverse=True,
    )
    selected: list[dict] = []
    per_doc_counts: dict[str, int] = {}
    deferred: list[dict] = []

    # First pass: encourage multi-document representation (max 2 chunks per doc initially)
    for match in sorted_matches:
        doc_key = str(match.get("document_id") or match.get("filename") or "")
        count = per_doc_counts.get(doc_key, 0)
        if count < 2:
            selected.append(match)
            per_doc_counts[doc_key] = count + 1
            if len(selected) >= top_k:
                break
        else:
            deferred.append(match)

    # Second pass: fill remaining slots with best remaining chunks
    if len(selected) < top_k:
        for match in deferred:
            selected.append(match)
            if len(selected) >= top_k:
                break

    selected.sort(
        key=lambda item: float(item.get("similarity_score") or 0.0),
        reverse=True,
    )
    return selected


async def answer_document_question(
    question: str,
    top_k: int = 5,
    document_ids: list[str] | None = None,
    conversation_history: list[dict] | None = None,
) -> dict:
    if not question or not question.strip():
        raise ValueError("Question cannot be empty.")

    # 1. Embed the question using the existing 384-dim SentenceTransformer
    query_embedding = embed_text(question)

    # 2. Retrieve candidate chunks (fetch broader pool for multi-document diversity)
    fetch_limit = min(max(top_k * 3, 12), 20)
    raw_matches = search_similar_chunks(
        query_embedding=query_embedding,
        top_k=fetch_limit,
        document_ids=document_ids,
    )

    # 3. Filter out clearly irrelevant chunks using similarity threshold
    min_score = settings.min_similarity_score
    filtered = [
        match
        for match in raw_matches
        if float(match.get("similarity_score") or 0.0) >= min_score
    ]

    matches = _rank_and_diversify(filtered, top_k)

    if not matches:
        return {
            "success": True,
            "question": question,
            "answer": (
                "I couldn't find relevant information in your uploaded documents."
                if not document_ids
                else "I couldn't find relevant information in the selected documents."
            ),
            "sources": [],
            "retrieved_chunks": 0,
            "documents_consulted": [],
        }

    # 4. Build crisp, unambiguous multi-document context for accurate attribution
    context_parts = []
    documents_consulted: list[str] = []
    seen_docs = set()

    for index, match in enumerate(matches, start=1):
        filename = match.get("filename") or "Unknown"
        if filename not in seen_docs:
            seen_docs.add(filename)
            documents_consulted.append(filename)
        header_parts = [f"[Source {index}]", f"Document: {filename}"]
        if match.get("page_number") is not None:
            header_parts.append(f"Page: {match['page_number']}")
        header_parts.append(f"Passage: {match.get('chunk_id')}")
        header_parts.append(f"Match: {round(float(match.get('similarity_score') or 0) * 100)}%")
        header = " | ".join(header_parts)
        excerpt = str(match.get("text", "")).strip()[:1600]
        context_parts.append(f"{header}\n\"\"\"\n{excerpt}\n\"\"\"")

    context = "\n\n".join(context_parts)

    # 5. Generate strictly grounded answer via local Ollama
    answer = await generate_answer(
        question=question,
        context=context,
        history=conversation_history,
    )

    # 6. Prepare traceable source references
    sources = [
        {
            "reference": index,
            "filename": match.get("filename"),
            "document_id": match.get("document_id"),
            "chunk_id": match.get("chunk_id"),
            "page_number": match.get("page_number"),
            "similarity_score": match.get("similarity_score"),
            "relevant_text": match.get("text"),
        }
        for index, match in enumerate(matches, start=1)
    ]

    return {
        "success": True,
        "question": question,
        "answer": answer,
        "retrieved_chunks": len(matches),
        "documents_consulted": documents_consulted,
        "sources": sources,
    }

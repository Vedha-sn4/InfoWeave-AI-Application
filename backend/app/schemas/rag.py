from pydantic import BaseModel, Field


class RAGRequest(BaseModel):
    question: str = Field(
        ...,
        min_length=1,
        max_length=2000,
    )

    top_k: int = Field(
        default=5,
        ge=1,
        le=10,
    )

    document_ids: list[str] | None = Field(default=None)
    conversation_id: str | None = Field(default=None, max_length=36)

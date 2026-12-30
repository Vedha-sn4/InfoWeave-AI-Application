from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "InfoWeave AI"
    app_version: str = "0.2.0"
    database_url: str
    ollama_url: str = "http://localhost:11434/api/chat"
    ollama_model: str = "qwen2.5:1.5b"
    ollama_timeout_seconds: float = 180.0
    ollama_health_timeout_seconds: float = 3.0
    embedding_model: str = "sentence-transformers/all-MiniLM-L6-v2"
    qdrant_collection: str = "infoweave_documents"
    max_upload_size_mb: int = 10
    min_similarity_score: float = 0.20
    api_access_key: str = ""
    cors_origins: str = (
        "http://127.0.0.1:5500,"
        "http://localhost:5500"
    )
    cors_origin_regex: str = ""

    @property
    def ollama_base_url(self) -> str:
        url = self.ollama_url.rstrip("/")
        for suffix in ("/api/chat", "/api/generate", "/api/tags"):
            if url.endswith(suffix):
                return url[: -len(suffix)]
        return url

    @property
    def max_upload_size_bytes(self) -> int:
        return max(1, self.max_upload_size_mb) * 1024 * 1024

    @property
    def cors_origin_list(self) -> list[str]:
        return [
            origin.strip().rstrip("/")
            for origin in self.cors_origins.split(",")
            if origin.strip()
        ]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()

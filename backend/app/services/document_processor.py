from io import BytesIO
from importlib import import_module
from pathlib import Path

from app.core.config import settings

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".txt"}
MAX_FILE_SIZE = settings.max_upload_size_bytes


def extract_pages(filename: str, file_content: bytes) -> list[dict]:
    """Extract text split by page when the format supports page numbers."""
    extension = Path(filename).suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise ValueError("Unsupported file type. Upload PDF, DOCX, or TXT.")

    if len(file_content) > settings.max_upload_size_bytes:
        raise ValueError(
            f"File is too large. Maximum size is {settings.max_upload_size_mb} MB."
        )

    if not file_content:
        raise ValueError("The uploaded file is empty.")

    if extension == ".pdf":
        try:
            pdf_module = import_module("fitz")
        except ModuleNotFoundError as exc:
            raise ValueError(
                "PDF support is unavailable. Install the PyMuPDF package."
            ) from exc

        pages: list[dict] = []
        with pdf_module.open(stream=file_content, filetype="pdf") as pdf:
            for index, page in enumerate(pdf, start=1):
                page_text = (page.get_text() or "").strip()
                if page_text:
                    pages.append({"page_number": index, "text": page_text})

        if not pages:
            raise ValueError(
                "No readable text found. Scanned PDFs may need OCR support."
            )
        return pages

    if extension == ".docx":
        try:
            document_module = import_module("docx")
        except ModuleNotFoundError as exc:
            raise ValueError(
                "DOCX support is unavailable. Install the python-docx package."
            ) from exc

        document = document_module.Document(BytesIO(file_content))

        paragraphs = [p.text for p in document.paragraphs if p.text.strip()]

        table_text = []
        for table in document.tables:
            for row in table.rows:
                table_text.append(" | ".join(cell.text for cell in row.cells))

        text = "\n".join(paragraphs + table_text).strip()
    else:
        try:
            text = file_content.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = file_content.decode("cp1252", errors="replace")
        text = text.strip()

    if not text:
        raise ValueError(
            "No readable text found. Scanned PDFs may need OCR support."
        )

    return [{"page_number": None, "text": text}]


def extract_text(filename: str, file_content: bytes) -> str:
    """Extract full plain text from a supported document."""
    pages = extract_pages(filename, file_content)
    return "\n".join(page["text"] for page in pages).strip()

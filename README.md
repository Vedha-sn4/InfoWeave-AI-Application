# InfoWeave AI

Private, local-first AI document intelligence and knowledge management platform built on a **₹0 budget** using local **Ollama (`qwen2.5:1.5b`)**, **PostgreSQL**, **Qdrant**, and **FastAPI**, with a static **HTML / CSS / JavaScript** frontend ready for **Vercel Free Tier**.

---

## Features

- **Document Management (PDF, DOCX, TXT)** — Upload, deduplicate by SHA-256 hash, extract text (with PDF page numbers), search, inspect details, and delete cleanly across PostgreSQL and Qdrant.
- **Multi-Document AI Assistant (RAG)** — Ask questions across all documents or selected documents with semantic retrieval (384-dim `all-MiniLM-L6-v2` embeddings in Qdrant), multi-document diversity ranking, similarity thresholding, saved conversation history (create, reopen, delete), and traceable source citations with page numbers and excerpts.
- **Automatic Document Summarization** — Chunk-based summarization via local Ollama producing short summary, detailed summary, key takeaways, people, organizations, dates, action items, and financial information. Stored in PostgreSQL with copy & regenerate controls. Document indexing succeeds even if Ollama is offline.
- **Smart Task & Deadline Manager** — Automatically extracts tasks and explicit deadlines from documents without inventing dates or assignees. Handles ambiguous numeric dates safely (e.g., `05/06/2027`), prevents duplicates on reprocessing, preserves manually edited tasks, supports list & timeline views, filtering, search, overdue detection, and free local browser notifications.
- **Interactive Knowledge Graph** — Extracts people, organizations, projects, tasks, events, dates, and documents into PostgreSQL with deduplicated relationships. Explore nodes interactively in a zero-dependency HTML5 Canvas graph with drag, pan, zoom, search, type filter, and entity inspector showing connected documents, organizations, and tasks.
- **Document Intelligence Dashboard** — Real-time PostgreSQL metrics and lightweight inline SVG charts for document processing, task status, task priority, upload activity, entity distribution, upcoming deadlines, extracted monetary values, and recent activity trail.
- **Zero-Cost Security & Accounts** — PBKDF2-SHA256 password hashing, hashed bearer sessions, account management, optional `API_ACCESS_KEY` header protection for Cloudflare Tunnel deployments, and strict CORS controls.

---

## Architecture (₹0 Budget)

```
Browser (Vercel Free Tier — static HTML/CSS/JS)
        │  HTTPS (CORS + optional X-API-Key)
        ▼
Cloudflare Tunnel Free Tier (exposes ONLY FastAPI :8000)
        │
        ▼
Local Windows PC (FastAPI Backend)
  ├── PostgreSQL (localhost:5432 — NEVER exposed)
  ├── Qdrant local vector DB (`infoweave_documents`, 384-dim)
  ├── Sentence Transformers (`all-MiniLM-L6-v2`, lazy-loaded)
  ├── spaCy (`en_core_web_sm`) + Hugging Face (`dslim/bert-base-NER`)
  └── Ollama (localhost:11434 — `qwen2.5:1.5b`, NEVER exposed)
```

> **Availability note:** Your Windows PC must be powered on, online, and running FastAPI + Ollama + Cloudflare Tunnel for the remotely deployed Vercel frontend to reach your local AI backend. When offline, the frontend displays a friendly "Backend offline" status without crashing.

---

## Folder Structure

```
Infoweave/
├── backend/
│   ├── app/
│   │   ├── api/            # FastAPI routers (documents, rag, conversations, tasks, graph, summaries, dashboard, intelligence, account, knowledge)
│   │   ├── core/           # Settings / environment configuration
│   │   ├── database/       # SQLAlchemy engine & non-destructive migrations
│   │   ├── models/         # ORM models (accounts, documents, summaries, conversations, tasks, entities, relationships, activity logs)
│   │   ├── schemas/        # Pydantic request schemas
│   │   └── services/       # Embedding, chunking, vector store, Ollama LLM, RAG, summarization, task extraction, knowledge graph, activity log
│   ├── tests/              # Automated unit & integration tests
│   ├── .env.example        # Environment template (copy to .env)
│   └── requirements.txt
├── frontend/
│   ├── index.html          # Preserved InfoWeave AI interface + new feature views
│   ├── config.js           # Runtime API base URL (overwritten at Vercel build time)
│   ├── css/style.css       # Original design tokens & extended component styles
│   └── js/                 # api.js, charts.js, graph.js, features.js, dashboard.js, main.js
├── infrastructure/
│   └── cloudflared/        # Example tunnel configuration
├── scripts/
│   ├── build_frontend_config.js
│   ├── start_backend.ps1
│   ├── start_local.ps1
│   └── start_tunnel.ps1
├── vercel.json
└── .gitignore
```

---

## Local Setup (Windows PowerShell)

### 1. Prerequisites
- Python 3.11+
- PostgreSQL 14/15 running locally
- Ollama installed with `qwen2.5:1.5b`:
  ```powershell
  ollama pull qwen2.5:1.5b
  ollama list
  ```

### 2. Backend Setup
```powershell
cd backend
Copy-Item .env.example .env
# Edit backend/.env with your PostgreSQL password and settings.

python -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements.txt
```

Create the database (once):
```powershell
psql -U postgres -c "CREATE DATABASE infoweave;"
```

### 3. Start Locally (Backend + Frontend)
Option A — one command launcher:
```powershell
.\scripts\start_local.ps1
```

Option B — manually in two terminals:
```powershell
# Terminal 1: FastAPI backend (auto-creates missing tables without deleting data)
cd backend
.\venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2: Static frontend
cd frontend
python -m http.server 5500 --bind 127.0.0.1
```

Open `http://127.0.0.1:5500` in your browser.

---

## Running Tests

```powershell
cd backend
.\venv\Scripts\python.exe -m unittest discover -s tests -v
```

Tests run against an isolated in-memory SQLite database and in-memory Qdrant store, so your real PostgreSQL records and `backend/data/qdrant` collection are never modified.

---

## Zero-Cost Deployment (Vercel + Cloudflare Tunnel)

### 1. Generate a Remote Access Key (Recommended)
```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```
Put that value into `backend/.env` as `API_ACCESS_KEY=...`. (Leave blank if you only use InfoWeave locally.)

### 2. Start the Free Cloudflare Tunnel
Install `cloudflared` (free):
```powershell
winget install --id Cloudflare.cloudflared
```
Start the quick tunnel (exposes **only** FastAPI port `8000`):
```powershell
.\scripts\start_tunnel.ps1
```
Copy the `https://*.trycloudflare.com` URL printed in the terminal. (For a permanent custom domain URL, see `infrastructure/cloudflared/config.example.yml`.)

### 3. Deploy Frontend to Vercel Free Tier
1. Push this repository to GitHub (verify `.env` and `backend/data/qdrant/` are excluded by `.gitignore`).
2. Import the repository into [Vercel](https://vercel.com) (Hobby / Free plan).
3. Keep the repository root as `.` (the root `vercel.json` runs `node scripts/build_frontend_config.js` and publishes `frontend/`).
4. In **Project Settings → Environment Variables**, add:
   - `INFOWEAVE_API_URL` = your `https://...` Cloudflare Tunnel URL (no trailing slash).
5. Deploy!
6. Add your final Vercel URL (e.g. `https://your-project.vercel.app`) to `CORS_ORIGINS` in `backend/.env` and restart the backend.
7. Open your Vercel URL → **Settings → Backend & local AI connection** → enter your `API_ACCESS_KEY` if enabled → click **Apply & test**.

> **Important:** Do **not** put `API_ACCESS_KEY`, database passwords, or private keys in Vercel frontend environment variables.

---

## Environment Variables (`backend/.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | *(required)* | Local PostgreSQL SQLAlchemy connection URL |
| `OLLAMA_URL` | `http://localhost:11434/api/chat` | Local Ollama chat endpoint |
| `OLLAMA_MODEL` | `qwen2.5:1.5b` | Configured Ollama model name |
| `OLLAMA_TIMEOUT_SECONDS` | `180` | Timeout per Ollama generation call |
| `OLLAMA_HEALTH_TIMEOUT_SECONDS` | `3` | Timeout for `/api/tags` health probe |
| `EMBEDDING_MODEL` | `sentence-transformers/all-MiniLM-L6-v2` | 384-dim Sentence Transformers model |
| `QDRANT_COLLECTION` | `infoweave_documents` | Existing Qdrant collection name |
| `MAX_UPLOAD_SIZE_MB` | `10` | Max upload size per document |
| `MIN_SIMILARITY_SCORE` | `0.20` | Minimum cosine similarity for RAG retrieval |
| `API_ACCESS_KEY` | `""` | Optional shared `X-API-Key` for remote tunnel access |
| `CORS_ORIGINS` | `http://127.0.0.1:5500,http://localhost:5500` | Comma-separated allowed browser origins |
| `CORS_ORIGIN_REGEX` | `""` | Optional regex for Vercel preview URLs |

---

## Troubleshooting

- **"Ollama offline"**: Run `ollama serve` or launch the Ollama desktop app, then confirm `ollama list` shows `qwen2.5:1.5b`.
- **"Backend offline" on Vercel**: Verify your PC is awake, FastAPI is running on port `8000`, `cloudflared` is running, and `INFOWEAVE_API_URL` matches the live tunnel URL.
- **CORS error on Vercel**: Add the exact `https://<app>.vercel.app` origin (no trailing slash) to `CORS_ORIGINS` in `backend/.env` and restart uvicorn.
- **401 Unauthorized after enabling `API_ACCESS_KEY`**: Enter the same key under **Settings → Optional remote API access key** in the browser.
- **Missing tasks or graph nodes for older documents**: Click **Extract from docs** in Tasks or **↻ Rebuild graph** in Knowledge Graph to populate from existing PostgreSQL analyses.

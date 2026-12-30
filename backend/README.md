# InfoWeave AI backend

## PostgreSQL setup

Create a PostgreSQL database and configure its URL in `backend/.env`:

```powershell
cd backend
Copy-Item .env.example .env
# Set DATABASE_URL in .env to your PostgreSQL username, password, host, and database.
psql -U postgres -c "CREATE DATABASE infoweave;"
python -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements.txt
.\venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

The application creates missing SQLAlchemy tables at startup. Existing Qdrant
vectors are retained; their available document IDs and filenames are registered
as legacy metadata. Their original upload dates and file sizes cannot be recovered
from Qdrant and are shown as unavailable.

## Document endpoints

- `POST /api/v1/knowledge/index` — extract, embed, and index a document; identical
  file content is only indexed once.
- `GET /api/v1/documents` — list document metadata; optional `search` filters by
  filename.
- `GET /api/v1/documents/search?filename=...` — search filenames.
- `GET /api/v1/documents/{document_id}` — get one document.
- `DELETE /api/v1/documents/{document_id}` — remove metadata and corresponding
  Qdrant vectors.
- `GET /api/v1/intelligence` and `PUT /api/v1/intelligence` — persist and list
  extracted document insights in PostgreSQL.
- `POST /api/v1/auth/register` and `POST /api/v1/auth/login` — create an account
  or start a bearer-token session. Passwords are PBKDF2-SHA256 hashed; session
  tokens are stored as SHA-256 hashes and expire after 30 days.
- `GET/PATCH /api/v1/account`, `POST /api/v1/account/password`,
  `GET /api/v1/account/sessions`, `DELETE /api/v1/account/sessions/{session_id}`,
  `POST /api/v1/auth/logout`, and
  `DELETE /api/v1/account` — profile, preferences, password, session, and
  account management. Account deletion does not delete the shared document
  library or Qdrant vectors.

The static frontend can be served locally from `frontend` with
`python -m http.server 5500 --bind 127.0.0.1`; its default API URL is
`http://127.0.0.1:8000`.

Run the focused document-management tests from `backend`:

```powershell
.\venv\Scripts\python.exe -m unittest discover -s tests -v
```

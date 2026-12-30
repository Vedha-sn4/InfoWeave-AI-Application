import os
import unittest
from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from qdrant_client import QdrantClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("DATABASE_URL", "sqlite://")

from app.core.config import settings
from app.database import Base, get_db
from app.main import app
from app.models.activity import ActivityLog
from app.models.conversation import ChatMessage, Conversation
from app.models.document import Document, DocumentAnalysis
from app.models.graph import Entity, EntityRelationship
from app.models.summary import DocumentSummary
from app.models.task import Task
from app.services import vector_store


class UpgradedFeaturesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        cls.session_factory = sessionmaker(
            bind=cls.engine,
            autoflush=False,
            expire_on_commit=False,
        )
        Base.metadata.create_all(bind=cls.engine)

    @classmethod
    def tearDownClass(cls):
        Base.metadata.drop_all(bind=cls.engine)
        cls.engine.dispose()

    def setUp(self):
        self.previous_qdrant = vector_store._client
        vector_store._client = QdrantClient(":memory:")
        vector_store.create_collection()

        def override_get_db():
            with self.session_factory() as session:
                yield session

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        app.dependency_overrides.clear()
        vector_store._client.close()
        vector_store._client = self.previous_qdrant
        with self.session_factory() as session:
            for model in (
                ActivityLog,
                ChatMessage,
                Conversation,
                EntityRelationship,
                Entity,
                Task,
                DocumentSummary,
                DocumentAnalysis,
                Document,
            ):
                session.query(model).delete()
            session.commit()

    def _seed_two_docs_with_vectors_and_analysis(self):
        vec_a = [0.5] + [0.0] * (vector_store.VECTOR_SIZE - 1)
        vec_b = [0.0, 0.5] + [0.0] * (vector_store.VECTOR_SIZE - 2)

        vector_store.store_chunks(
            "doc-alpha",
            "Orion_Project_Plan.pdf",
            [
                {
                    "chunk_id": 0,
                    "text": "Mira Patel leads Project Orion at Acme Labs. Submit the security audit by 2027-03-12.",
                    "character_count": 88,
                    "page_number": 2,
                    "embedding": vec_a,
                }
            ],
        )
        vector_store.store_chunks(
            "doc-beta",
            "Q4_Budget.docx",
            [
                {
                    "chunk_id": 0,
                    "text": "Total approved budget is ₹250,000 for Project Orion infrastructure.",
                    "character_count": 68,
                    "page_number": None,
                    "embedding": vec_b,
                }
            ],
        )

        with self.session_factory() as session:
            session.add(
                Document(
                    id="doc-alpha",
                    filename="Orion_Project_Plan.pdf",
                    file_type="pdf",
                    file_size=1024,
                    processing_status="indexed",
                    chunk_count=1,
                    page_count=4,
                )
            )
            session.add(
                Document(
                    id="doc-beta",
                    filename="Q4_Budget.docx",
                    file_type="docx",
                    file_size=2048,
                    processing_status="indexed",
                    chunk_count=1,
                )
            )
            session.commit()

        analysis_alpha = {
            "entities": [
                {
                    "text": "Mira Patel",
                    "label": "PERSON",
                    "description": "People, including fictional",
                    "role": "Lead",
                    "context": "Mira Patel works at Acme Labs on Project Orion.",
                    "related_entities": ["Acme Labs"],
                },
                {
                    "text": "Acme Labs",
                    "label": "ORG",
                    "description": "Companies, agencies, institutions",
                    "context": "Mira Patel works at Acme Labs on Project Orion.",
                    "related_entities": ["Mira Patel"],
                },
            ],
            "dates": [
                {
                    "text": "March 12, 2027",
                    "parsed_date": "2027-03-12",
                    "context": "Submit the security audit by March 12, 2027.",
                },
                {
                    "text": "05/06/2027",
                    "parsed_date": None,
                    "context": "Optional check on 05/06/2027.",
                },
            ],
            "tasks": [
                {
                    "text": "Urgent: submit the security audit for Project Orion before March 12, 2027, assigned to Mira Patel.",
                    "type": "TASK",
                    "assignee": "Mira Patel",
                    "deadline": "March 12, 2027",
                    "deadline_date": "2027-03-12",
                },
                {
                    "text": "Review ambiguous follow-up scheduled on 05/06/2027.",
                    "type": "TASK",
                    "assignee": None,
                    "deadline": "05/06/2027",
                    "deadline_date": None,
                },
            ],
            "events": [
                {
                    "text": "Project Orion kickoff meeting with Mira Patel and Acme Labs on March 12, 2027.",
                    "type": "EVENT",
                    "deadline": "March 12, 2027",
                    "deadline_date": "2027-03-12",
                }
            ],
            "money": [
                {
                    "text": "₹250,000",
                    "type": "MONEY",
                    "context": "Total approved budget is ₹250,000.",
                }
            ],
            "cleaned_text_preview": "Mira Patel works at Acme Labs on Project Orion.",
        }

        res = self.client.put(
            "/api/v1/intelligence",
            json={"document_id": "doc-alpha", "analysis": analysis_alpha},
        )
        self.assertEqual(res.status_code, 200, res.text)
        return vec_a, vec_b

    def test_conversations_multidoc_filter_and_page_citations(self):
        vec_a, _ = self._seed_two_docs_with_vectors_and_analysis()

        created = self.client.post(
            "/api/v1/conversations",
            json={"title": "Orion Q&A", "document_ids": ["doc-alpha"]},
        )
        self.assertEqual(created.status_code, 201, created.text)
        conv_id = created.json()["id"]

        with (
            patch("app.services.rag_processor.embed_text", return_value=vec_a),
            patch(
                "app.services.rag_processor.generate_answer",
                new_callable=AsyncMock,
                return_value="Mira Patel leads Project Orion [Source 1].",
            ) as mock_llm,
        ):
            msg_res = self.client.post(
                f"/api/v1/conversations/{conv_id}/messages",
                json={"question": "Who leads Project Orion?", "top_k": 5},
            )

        self.assertEqual(msg_res.status_code, 200, msg_res.text)
        assistant = msg_res.json()["assistant_message"]
        self.assertEqual(assistant["sources"][0]["document_id"], "doc-alpha")
        self.assertEqual(assistant["sources"][0]["page_number"], 2)
        self.assertEqual(mock_llm.await_count, 1)

        # Reopen conversation verifies persisted history
        fetched = self.client.get(f"/api/v1/conversations/{conv_id}")
        self.assertEqual(fetched.status_code, 200, fetched.text)
        self.assertEqual(len(fetched.json()["messages"]), 2)

        # Delete conversation cleans up messages
        deleted = self.client.delete(f"/api/v1/conversations/{conv_id}")
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self.client.get(f"/api/v1/conversations/{conv_id}").status_code, 404)

    def test_tasks_extraction_dedup_manual_edit_preservation_and_ambiguous_dates(self):
        self._seed_two_docs_with_vectors_and_analysis()

        tasks_res = self.client.get("/api/v1/tasks")
        self.assertEqual(tasks_res.status_code, 200, tasks_res.text)
        tasks = tasks_res.json()["tasks"]
        self.assertEqual(len(tasks), 2)

        audit_task = next(t for t in tasks if "security audit" in t["title"].lower())
        ambiguous_task = next(t for t in tasks if "ambiguous" in t["title"].lower())

        self.assertEqual(audit_task["priority"], "critical")
        self.assertEqual(audit_task["assignee"], "Mira Patel")
        self.assertEqual(audit_task["due_date"], "2027-03-12")
        self.assertIsNone(ambiguous_task["due_date"])
        self.assertEqual(ambiguous_task["due_date_text"], "05/06/2027")

        # User manually edits the extracted task
        edit = self.client.patch(
            f"/api/v1/tasks/{audit_task['id']}",
            json={"priority": "low", "status": "in_progress", "assignee": "Ananya Rao"},
        )
        self.assertEqual(edit.status_code, 200, edit.text)
        self.assertTrue(edit.json()["is_manually_edited"])

        # Re-extracting must NOT duplicate or overwrite manual edits
        reextract = self.client.post("/api/v1/tasks/extract")
        self.assertEqual(reextract.status_code, 200, reextract.text)
        self.assertEqual(reextract.json()["created"], 0)

        after = self.client.get(f"/api/v1/tasks/{audit_task['id']}").json()
        self.assertEqual(after["priority"], "low")
        self.assertEqual(after["status"], "in_progress")
        self.assertEqual(after["assignee"], "Ananya Rao")

        # Create manual overdue task and verify overdue status
        past_date = (date.today() - timedelta(days=3)).isoformat()
        manual = self.client.post(
            "/api/v1/tasks",
            json={"title": "Past due manual task", "due_date": past_date, "priority": "high"},
        )
        self.assertEqual(manual.status_code, 201, manual.text)
        self.assertEqual(manual.json()["status"], "overdue")

        # Delete manual task
        self.assertEqual(self.client.delete(f"/api/v1/tasks/{manual.json()['id']}").status_code, 200)

    def test_knowledge_graph_entities_relationships_and_deduplication(self):
        self._seed_two_docs_with_vectors_and_analysis()

        graph = self.client.get("/api/v1/graph").json()
        self.assertTrue(graph["success"])
        names = {n["name"] for n in graph["nodes"]}
        self.assertIn("Mira Patel", names)
        self.assertIn("Acme Labs", names)
        self.assertIn("Project Orion", names)

        # Rebuild includes doc-beta node; a second rebuild must be strictly idempotent
        first_rebuild = self.client.post("/api/v1/graph/rebuild").json()
        self.assertEqual(first_rebuild["documents_processed"], 2)
        second_rebuild = self.client.post("/api/v1/graph/rebuild").json()
        self.assertEqual(second_rebuild["entities_count"], first_rebuild["entities_count"])
        self.assertEqual(second_rebuild["relationships_count"], first_rebuild["relationships_count"])

        mira_node = next(n for n in graph["nodes"] if n["name"] == "Mira Patel")
        detail = self.client.get(f"/api/v1/graph/entities/{mira_node['id']}").json()
        self.assertTrue(detail["connected_documents"])
        self.assertTrue(detail["connected_organizations"])
        self.assertTrue(detail["connected_tasks"])

    def test_summary_generation_and_graceful_ollama_failure(self):
        self._seed_two_docs_with_vectors_and_analysis()

        mock_summary = {
            "short_summary": "Project Orion update led by Mira Patel.",
            "detailed_summary": "Mira Patel at Acme Labs is preparing the security audit due March 12, 2027.",
            "key_takeaways": ["Security audit due March 12, 2027"],
            "people": ["Mira Patel"],
            "organizations": ["Acme Labs"],
            "important_dates": ["March 12, 2027"],
            "action_items": ["Submit the security audit"],
            "financial_info": ["₹250,000"],
            "model_name": "qwen2.5:1.5b",
        }

        with patch(
            "app.services.summary_service.summarize_document_text",
            new_callable=AsyncMock,
            return_value=mock_summary,
        ):
            regen = self.client.post("/api/v1/documents/doc-alpha/summary/regenerate")
        self.assertEqual(regen.status_code, 200, regen.text)
        self.assertTrue(regen.json()["success"])
        self.assertEqual(regen.json()["summary"]["status"], "completed")
        self.assertEqual(regen.json()["summary"]["short_summary"], mock_summary["short_summary"])

        # Ollama offline must fail gracefully without deleting the document
        with patch(
            "app.services.summary_service.summarize_document_text",
            new_callable=AsyncMock,
            side_effect=RuntimeError("Cannot connect to Ollama. Make sure Ollama is running locally."),
        ):
            offline = self.client.post("/api/v1/documents/doc-beta/summary/regenerate")
        self.assertEqual(offline.status_code, 200, offline.text)
        self.assertEqual(offline.json()["summary"]["status"], "unavailable")
        self.assertEqual(self.client.get("/api/v1/documents/doc-beta").status_code, 200)

    def test_dashboard_stats_and_api_key_guard(self):
        self._seed_two_docs_with_vectors_and_analysis()

        stats = self.client.get("/api/v1/dashboard/stats").json()
        self.assertEqual(stats["documents"]["all_total"], 2)
        self.assertEqual(stats["documents"]["indexed"], 2)
        self.assertEqual(stats["tasks"]["total"], 2)
        self.assertGreater(stats["entities"]["total"], 0)
        self.assertEqual(stats["financial"]["count"], 1)

        # Verify optional API access key guard
        with patch.object(settings, "api_access_key", "secret-tunnel-key"):
            with patch(
                "app.main.check_ollama_health",
                new_callable=AsyncMock,
                return_value={"available": False, "model": "qwen2.5:1.5b", "model_available": False},
            ):
                health = self.client.get("/api/v1/health")
                self.assertEqual(health.status_code, 200)
                self.assertTrue(health.json()["auth_required"])

            blocked = self.client.get("/api/v1/documents")
            self.assertEqual(blocked.status_code, 401)

            allowed = self.client.get(
                "/api/v1/documents",
                headers={"X-API-Key": "secret-tunnel-key"},
            )
            self.assertEqual(allowed.status_code, 200)


if __name__ == "__main__":
    unittest.main()

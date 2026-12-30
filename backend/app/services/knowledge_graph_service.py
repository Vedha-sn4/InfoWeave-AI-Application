import hashlib
import re
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.document import Document, DocumentAnalysis
from app.models.graph import Entity, EntityRelationship
from app.models.task import Task

PROJECT_PATTERN = re.compile(
    r"\b(?:Project\s+[A-Z][A-Za-z0-9_-]+|[A-Z][A-Za-z0-9_-]+\s+Project)\b"
)

ALLOWED_ENTITY_TYPES = {
    "person",
    "organization",
    "project",
    "task",
    "event",
    "document",
    "date",
}


def _normalize_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip())


def _entity_key(entity_type: str, name: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", " ", name.casefold()).strip()
    return f"{entity_type}:{normalized}"[:320]


def _edge_key(source_id: str, target_id: str, relation_type: str, document_id: str | None) -> str:
    raw = f"{source_id}|{target_id}|{relation_type}|{document_id or ''}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _upsert_entity(
    db: Session,
    cache: dict[str, Entity],
    entity_type: str,
    name: str,
    description: str = "",
    metadata: dict | None = None,
) -> Entity | None:
    clean_name = _normalize_name(name)
    if not clean_name or len(clean_name) < 2 or entity_type not in ALLOWED_ENTITY_TYPES:
        return None
    clean_name = clean_name[:240]
    key = _entity_key(entity_type, clean_name)
    if key in cache:
        entity = cache[key]
        if description and not entity.description:
            entity.description = description[:500]
        if metadata:
            merged = dict(entity.metadata_json or {})
            for k, v in metadata.items():
                if v and not merged.get(k):
                    merged[k] = v
            entity.metadata_json = merged
        entity.updated_at = datetime.now(timezone.utc)
        return entity

    existing = db.scalar(select(Entity).where(Entity.normalized_key == key))
    if existing:
        if description and not existing.description:
            existing.description = description[:500]
        if metadata:
            merged = dict(existing.metadata_json or {})
            for k, v in metadata.items():
                if v and not merged.get(k):
                    merged[k] = v
            existing.metadata_json = merged
        existing.updated_at = datetime.now(timezone.utc)
        cache[key] = existing
        return existing

    now = datetime.now(timezone.utc)
    entity = Entity(
        id=str(uuid4()),
        normalized_key=key,
        name=clean_name,
        entity_type=entity_type,
        description=description[:500],
        metadata_json=metadata or {},
        document_count=0,
        created_at=now,
        updated_at=now,
    )
    db.add(entity)
    db.flush()
    cache[key] = entity
    return entity


def _upsert_edge(
    db: Session,
    edge_cache: set[str],
    source: Entity | None,
    target: Entity | None,
    relation_type: str,
    document_id: str | None,
    evidence: str = "",
) -> bool:
    if not source or not target or source.id == target.id:
        return False
    key = _edge_key(source.id, target.id, relation_type, document_id)
    if key in edge_cache:
        return False
    existing = db.scalar(
        select(EntityRelationship.id).where(EntityRelationship.dedupe_key == key)
    )
    if existing:
        edge_cache.add(key)
        return False
    rel = EntityRelationship(
        id=str(uuid4()),
        source_entity_id=source.id,
        target_entity_id=target.id,
        relation_type=relation_type[:80],
        document_id=document_id,
        evidence=(evidence or "")[:500],
        dedupe_key=key,
        created_at=datetime.now(timezone.utc),
    )
    db.add(rel)
    edge_cache.add(key)
    return True


def _extract_projects(text: str) -> list[str]:
    found = []
    seen = set()
    for match in PROJECT_PATTERN.finditer(text or ""):
        name = _normalize_name(match.group(0))
        if name.lower() in {"the project", "this project", "our project", "new project"}:
            continue
        if name.casefold() not in seen:
            seen.add(name.casefold())
            found.append(name)
    return found


def _short_label(text: str, max_len: int = 80) -> str:
    clean = _normalize_name(text)
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 1].rstrip() + "…"


def sync_graph_for_document(
    db: Session,
    document: Document,
    analysis: dict | None = None,
) -> dict:
    """
    Build/update knowledge graph entities and relationships from a document,
    its NLP analysis, and its PostgreSQL tasks.
    """
    analysis = analysis or {}
    entity_cache: dict[str, Entity] = {}
    edge_cache: set[str] = set()
    edges_created = 0

    doc_entity = _upsert_entity(
        db,
        entity_cache,
        "document",
        document.filename,
        description=f"{(document.file_type or 'doc').upper()} document",
        metadata={
            "document_id": document.id,
            "file_type": document.file_type,
            "chunk_count": document.chunk_count,
        },
    )

    people_entities: dict[str, Entity] = {}
    org_entities: dict[str, Entity] = {}
    project_entities: dict[str, Entity] = {}

    # 1. Projects detected in filename or analysis preview
    project_source_text = " ".join(
        [
            document.filename.replace("_", " ").replace("-", " "),
            str(analysis.get("cleaned_text_preview") or ""),
            " ".join(str(t.get("text") or "") for t in (analysis.get("tasks") or [])),
            " ".join(str(e.get("text") or "") for e in (analysis.get("events") or [])),
        ]
    )
    for project_name in _extract_projects(project_source_text):
        proj = _upsert_entity(
            db, entity_cache, "project", project_name, description="Project referenced in documents"
        )
        if proj:
            project_entities[project_name.casefold()] = proj
            if _upsert_edge(db, edge_cache, doc_entity, proj, "references", document.id, project_name):
                edges_created += 1

    # 2. People and Organizations from NLP NER
    for raw_ent in analysis.get("entities") or []:
        label = str(raw_ent.get("label") or "").upper()
        name = _normalize_name(str(raw_ent.get("text") or ""))
        context = str(raw_ent.get("context") or "")
        if not name or len(name) < 2:
            continue
        if label in ("PERSON", "PER"):
            # Skip obvious noise / single punctuation / digits
            if not re.search(r"[A-Za-z]", name):
                continue
            person = _upsert_entity(
                db,
                entity_cache,
                "person",
                name,
                description=raw_ent.get("role") or raw_ent.get("description") or "Person",
                metadata={"role": raw_ent.get("role")} if raw_ent.get("role") else None,
            )
            if person:
                people_entities[name.casefold()] = person
                if _upsert_edge(db, edge_cache, doc_entity, person, "mentions", document.id, context):
                    edges_created += 1
        elif label == "ORG":
            if not re.search(r"[A-Za-z]", name):
                continue
            org = _upsert_entity(
                db,
                entity_cache,
                "organization",
                name,
                description=raw_ent.get("description") or "Organization",
            )
            if org:
                org_entities[name.casefold()] = org
                if _upsert_edge(db, edge_cache, doc_entity, org, "mentions", document.id, context):
                    edges_created += 1

    # 3. Person <-> Organization relationships from co-occurring context
    for raw_ent in analysis.get("entities") or []:
        label = str(raw_ent.get("label") or "").upper()
        if label not in ("PERSON", "PER"):
            continue
        person = people_entities.get(_normalize_name(str(raw_ent.get("text") or "")).casefold())
        context = str(raw_ent.get("context") or "").casefold()
        if not person:
            continue
        related = [str(r).casefold() for r in (raw_ent.get("related_entities") or [])]
        for org_key, org_ent in org_entities.items():
            if org_key in related or (context and org_key in context):
                relation = "works_for" if any(
                    cue in context for cue in ("works at", "works for", "employed", "manager", "engineer", "lead", "director", "ceo", "founder", "team", "at ")
                ) else "associated_with"
                if _upsert_edge(db, edge_cache, person, org_ent, relation, document.id, raw_ent.get("context") or ""):
                    edges_created += 1

    # 4. Dates
    date_entities: dict[str, Entity] = {}
    for raw_date in (analysis.get("dates") or [])[:25]:
        date_text = str(raw_date.get("parsed_date") or raw_date.get("text") or "").strip()
        if not date_text:
            continue
        date_ent = _upsert_entity(
            db,
            entity_cache,
            "date",
            date_text,
            description=raw_date.get("text") or date_text,
            metadata={"parsed_date": raw_date.get("parsed_date")},
        )
        if date_ent:
            date_entities[date_text.casefold()] = date_ent
            if _upsert_edge(db, edge_cache, doc_entity, date_ent, "mentions", document.id, raw_date.get("context") or ""):
                edges_created += 1

    # 5. Events
    for raw_event in (analysis.get("events") or [])[:20]:
        event_text = str(raw_event.get("text") or "").strip()
        if len(event_text) < 10:
            continue
        event_ent = _upsert_entity(
            db,
            entity_cache,
            "event",
            _short_label(event_text, 75),
            description=event_text[:400],
        )
        if not event_ent:
            continue
        if _upsert_edge(db, edge_cache, doc_entity, event_ent, "mentions", document.id, event_text):
            edges_created += 1
        lower = event_text.casefold()
        for person_key, person_ent in people_entities.items():
            if person_key in lower:
                if _upsert_edge(db, edge_cache, person_ent, event_ent, "participates_in", document.id, event_text):
                    edges_created += 1
        for org_key, org_ent in org_entities.items():
            if org_key in lower:
                if _upsert_edge(db, edge_cache, org_ent, event_ent, "participates_in", document.id, event_text):
                    edges_created += 1
        ev_date = raw_event.get("deadline_date") or raw_event.get("deadline")
        if ev_date and str(ev_date).casefold() in date_entities:
            if _upsert_edge(db, edge_cache, event_ent, date_entities[str(ev_date).casefold()], "scheduled_on", document.id, event_text):
                edges_created += 1

    # 6. Tasks linked to this document in PostgreSQL
    tasks = db.scalars(select(Task).where(Task.document_id == document.id)).all()
    for task in tasks:
        task_ent = _upsert_entity(
            db,
            entity_cache,
            "task",
            _short_label(task.title, 75),
            description=task.title,
            metadata={"task_id": task.id, "status": task.status, "priority": task.priority},
        )
        if not task_ent:
            continue
        if _upsert_edge(db, edge_cache, doc_entity, task_ent, "contains_task", document.id, task.title):
            edges_created += 1
        if task.assignee:
            assignee_ent = people_entities.get(task.assignee.casefold()) or _upsert_entity(
                db, entity_cache, "person", task.assignee, description="Task assignee"
            )
            if _upsert_edge(db, edge_cache, assignee_ent, task_ent, "assigned_to", document.id, task.title):
                edges_created += 1
        if task.project:
            proj_ent = project_entities.get(task.project.casefold()) or _upsert_entity(
                db, entity_cache, "project", task.project, description="Project"
            )
            if _upsert_edge(db, edge_cache, task_ent, proj_ent, "belongs_to", document.id, task.title):
                edges_created += 1
        if task.organization:
            org_ent = org_entities.get(task.organization.casefold()) or _upsert_entity(
                db, entity_cache, "organization", task.organization, description="Organization"
            )
            if _upsert_edge(db, edge_cache, task_ent, org_ent, "associated_with", document.id, task.title):
                edges_created += 1
        if task.due_date:
            d_ent = _upsert_entity(
                db,
                entity_cache,
                "date",
                task.due_date.isoformat(),
                description=task.due_date_text or task.due_date.isoformat(),
            )
            if _upsert_edge(db, edge_cache, task_ent, d_ent, "scheduled_on", document.id, task.title):
                edges_created += 1

    # Refresh document_count for entities touched
    _refresh_document_counts(db, list(entity_cache.values()))
    db.commit()

    return {
        "entities_touched": len(entity_cache),
        "edges_created": edges_created,
    }


def _refresh_document_counts(db: Session, entities: list[Entity]) -> None:
    if not entities:
        return
    entity_ids = [e.id for e in entities]
    counts: dict[str, set[str]] = {eid: set() for eid in entity_ids}
    rels = db.execute(
        select(
            EntityRelationship.source_entity_id,
            EntityRelationship.target_entity_id,
            EntityRelationship.document_id,
        ).where(
            EntityRelationship.document_id.is_not(None),
            (
                EntityRelationship.source_entity_id.in_(entity_ids)
                | EntityRelationship.target_entity_id.in_(entity_ids)
            ),
        )
    ).all()
    for src, tgt, doc_id in rels:
        if src in counts and doc_id:
            counts[src].add(doc_id)
        if tgt in counts and doc_id:
            counts[tgt].add(doc_id)
    for ent in entities:
        ent.document_count = max(1 if ent.entity_type == "document" else 0, len(counts.get(ent.id, set())))


def rebuild_full_graph(db: Session) -> dict:
    """Rebuild/sync knowledge graph from all existing documents and analyses."""
    documents = db.scalars(select(Document)).all()
    analyses = {
        a.document_id: a.analysis
        for a in db.scalars(select(DocumentAnalysis)).all()
    }
    total_edges = 0
    for document in documents:
        res = sync_graph_for_document(db, document, analyses.get(document.id) or {})
        total_edges += res["edges_created"]
    entity_total = db.scalar(select(func.count()).select_from(Entity)) or 0
    rel_total = db.scalar(select(func.count()).select_from(EntityRelationship)) or 0
    return {
        "documents_processed": len(documents),
        "entities_count": entity_total,
        "relationships_count": rel_total,
        "edges_created": total_edges,
    }


def get_graph_data(
    db: Session,
    entity_type: str | None = None,
    search: str = "",
) -> dict:
    statement = select(Entity)
    if entity_type and entity_type.lower() in ALLOWED_ENTITY_TYPES:
        statement = statement.where(Entity.entity_type == entity_type.lower())
    if search.strip():
        statement = statement.where(Entity.name.ilike(f"%{search.strip()}%"))

    matched_entities = db.scalars(
        statement.order_by(Entity.document_count.desc(), Entity.name.asc())
    ).all()
    matched_ids = {e.id for e in matched_entities}

    # Include directly connected neighbor edges for context when filtering
    all_edges = db.scalars(select(EntityRelationship)).all()
    edges = []
    neighbor_ids: set[str] = set()
    for rel in all_edges:
        if entity_type or search.strip():
            if rel.source_entity_id in matched_ids or rel.target_entity_id in matched_ids:
                edges.append(rel)
                neighbor_ids.add(rel.source_entity_id)
                neighbor_ids.add(rel.target_entity_id)
        else:
            edges.append(rel)

    nodes_map = {e.id: e for e in matched_entities}
    if neighbor_ids - matched_ids:
        extras = db.scalars(select(Entity).where(Entity.id.in_(neighbor_ids - matched_ids))).all()
        for e in extras:
            nodes_map[e.id] = e

    # Type distribution across all entities
    counts_rows = db.execute(
        select(Entity.entity_type, func.count()).group_by(Entity.entity_type)
    ).all()
    type_counts = {row[0]: row[1] for row in counts_rows}

    return {
        "nodes": [
            {
                "id": e.id,
                "name": e.name,
                "entity_type": e.entity_type,
                "description": e.description,
                "document_count": e.document_count,
                "metadata": e.metadata_json or {},
                "highlighted": e.id in matched_ids,
            }
            for e in nodes_map.values()
        ],
        "edges": [
            {
                "id": r.id,
                "source": r.source_entity_id,
                "target": r.target_entity_id,
                "relation_type": r.relation_type,
                "document_id": r.document_id,
                "evidence": r.evidence,
            }
            for r in edges
            if r.source_entity_id in nodes_map and r.target_entity_id in nodes_map
        ],
        "counts": type_counts,
        "total_nodes": len(nodes_map),
        "total_edges": len(
            [r for r in edges if r.source_entity_id in nodes_map and r.target_entity_id in nodes_map]
        ),
    }


def get_entity_detail(db: Session, entity_id: str) -> dict | None:
    entity = db.get(Entity, entity_id)
    if not entity:
        return None

    rels = db.scalars(
        select(EntityRelationship).where(
            (EntityRelationship.source_entity_id == entity_id)
            | (EntityRelationship.target_entity_id == entity_id)
        )
    ).all()

    neighbor_ids = {
        r.target_entity_id if r.source_entity_id == entity_id else r.source_entity_id
        for r in rels
    }
    neighbors = {
        e.id: e
        for e in db.scalars(select(Entity).where(Entity.id.in_(neighbor_ids))).all()
    } if neighbor_ids else {}

    doc_ids = {r.document_id for r in rels if r.document_id}
    if entity.entity_type == "document" and (entity.metadata_json or {}).get("document_id"):
        doc_ids.add(entity.metadata_json["document_id"])
    docs = db.scalars(select(Document).where(Document.id.in_(doc_ids))).all() if doc_ids else []

    connected_tasks = []
    connected_orgs = []
    relationships = []
    seen_task_ids = set()
    seen_org_ids = set()

    for rel in rels:
        outgoing = rel.source_entity_id == entity_id
        other_id = rel.target_entity_id if outgoing else rel.source_entity_id
        other = neighbors.get(other_id)
        if not other:
            continue
        relationships.append(
            {
                "id": rel.id,
                "direction": "outgoing" if outgoing else "incoming",
                "relation_type": rel.relation_type,
                "entity_id": other.id,
                "entity_name": other.name,
                "entity_type": other.entity_type,
                "evidence": rel.evidence,
                "document_id": rel.document_id,
            }
        )
        if other.entity_type == "task" and other.id not in seen_task_ids:
            seen_task_ids.add(other.id)
            connected_tasks.append(
                {
                    "id": other.id,
                    "title": other.description or other.name,
                    "task_id": (other.metadata_json or {}).get("task_id"),
                    "status": (other.metadata_json or {}).get("status"),
                    "priority": (other.metadata_json or {}).get("priority"),
                }
            )
        if other.entity_type == "organization" and other.id not in seen_org_ids:
            seen_org_ids.add(other.id)
            connected_orgs.append({"id": other.id, "name": other.name})

    return {
        "entity": {
            "id": entity.id,
            "name": entity.name,
            "entity_type": entity.entity_type,
            "description": entity.description,
            "document_count": entity.document_count,
            "metadata": entity.metadata_json or {},
        },
        "connected_documents": [
            {"id": d.id, "filename": d.filename, "file_type": d.file_type} for d in docs
        ],
        "connected_tasks": connected_tasks,
        "connected_organizations": connected_orgs,
        "relationships": relationships,
    }

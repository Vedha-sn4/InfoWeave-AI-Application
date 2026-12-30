from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.services.activity_service import log_activity
from app.services.knowledge_graph_service import (
    get_entity_detail,
    get_graph_data,
    rebuild_full_graph,
)

router = APIRouter(prefix="/api/v1/graph", tags=["Knowledge Graph"])


@router.get("")
def read_knowledge_graph(
    entity_type: str = Query(default="", max_length=40),
    search: str = Query(default="", max_length=200),
    db: Session = Depends(get_db),
):
    return {
        "success": True,
        **get_graph_data(db, entity_type=entity_type or None, search=search),
    }


@router.get("/entities/{entity_id}")
def read_entity_detail(entity_id: str, db: Session = Depends(get_db)):
    detail = get_entity_detail(db, entity_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Entity not found.")
    return {"success": True, **detail}


@router.post("/rebuild")
def rebuild_knowledge_graph(db: Session = Depends(get_db)):
    result = rebuild_full_graph(db)
    log_activity(
        db,
        "graph_updated",
        "Knowledge graph rebuilt",
        f"{result['entities_count']} entities and {result['relationships_count']} relationships",
        metadata=result,
        commit=True,
    )
    return {"success": True, **result}

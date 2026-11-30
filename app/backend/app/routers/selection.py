from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..db import combined_table, database_ready
from ..deps import get_session
from ..session_manager import Session

router = APIRouter(prefix="/api/selection", tags=["selection"])


class SelectionRequest(BaseModel):
    genera: list[str] = Field(default_factory=list)
    species: list[str] = Field(default_factory=list)
    phyla: list[str] = Field(default_factory=list)


def _payload(session: Session) -> dict:
    """The selection, plus the session's filter_key: "initial" when nothing narrows the views, otherwise a name for the filter now in force. Enables to toggle around without recomputing the networks every time."""
    genera, species, phyla = session.taxon_selection
    return {"genera": list(genera), "species": list(species), "phyla": list(phyla), "filter_key": session.filter_key()}


def _dedupe(items: list[str]) -> tuple:
    """Drops repeats, keeps the order the user picked things in."""
    return tuple(dict.fromkeys(items))


@router.get("") # returns the current list of genera/species for the current session
def get_selection(session: Session = Depends(get_session)):
    """The genera/species currently narrowing the network and charts."""
    return _payload(session)


@router.put("") # returns a new list of genera/species for the current session
def set_selection(body: SelectionRequest, session: Session = Depends(get_session)):
    """Replaces the whole selection."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    genera = _dedupe(body.genera)
    species = _dedupe(body.species)
    phyla = _dedupe(body.phyla)

    taxon_df = combined_table(session, "taxon_table")
    unknown_genera = sorted(set(genera) - set(taxon_df["genus"].dropna().unique()))
    unknown_species = sorted(set(species) - set(taxon_df["species"].dropna().unique()))
    unknown_phyla = sorted(set(phyla) - set(taxon_df["phylum"].dropna().unique()))
    if unknown_genera or unknown_species or unknown_phyla:
        parts = []
        if unknown_phyla:
            parts.append(f"phyla {unknown_phyla}")
        if unknown_genera:
            parts.append(f"genera {unknown_genera}")
        if unknown_species:
            parts.append(f"species {unknown_species}")
        raise HTTPException(status_code=400, detail=f"Not in the dataset: {', '.join(parts)}.")

    with session.lock:
        session.taxon_selection = (genera, species, phyla)
        if genera or species or phyla:
            session.last_query_result = None
    return _payload(session)


@router.delete("")
def clear_selection(session: Session = Depends(get_session)):
    with session.lock:
        session.taxon_selection = ((), (), ())
    return _payload(session)

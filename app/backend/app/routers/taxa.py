from fastapi import APIRouter, Depends, HTTPException

from ..db import combined_table, database_ready
from ..deps import get_session
from ..session_manager import Session

router = APIRouter(prefix="/api/taxa", tags=["taxa"])

@router.get("")
def list_taxa(session: Session = Depends(get_session)):
    """Every phylum in the dataset with the genera filed under it, each with its species (and how many genomes each has), that feeds the Phylum -> Genus -> Species combobox above the network graph."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    taxon_df = combined_table(session, "taxon_table")
    taxon_df = taxon_df.dropna(subset=["phylum", "genus", "species"])

    phyla = []
    for phylum, p_group in taxon_df.groupby("phylum", sort=True):
        genera = []
        for genus, g_group in p_group.groupby("genus", sort=True):
            species = [
                {"species": sp, "genome_count": int(len(sp_group))}
                for sp, sp_group in g_group.groupby("species", sort=True)
            ]
            genera.append({"genus": genus, "genome_count": int(len(g_group)), "species": species})
        phyla.append({"phylum": phylum, "genome_count": int(len(p_group)), "genera": genera})
    return {"phyla": phyla}
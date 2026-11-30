import logging

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import bindparam, text
from sqlalchemy.exc import OperationalError

from ..base_cache import base_cache
from ..db import combined_table, database_ready, db_connection
from ..response_builders import build_genome_list_payload
from ..deps import get_session
from ..session_manager import Session
from ..stats import compute_genome_gini

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/genomes", tags=["genomes"])


def _norm_strand(value) -> str:
    """'+', '-' or '.' (unknown) whatever way the pipeline stored the strand."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return "."
    s = str(value).strip().lower()
    if s in ("+", "1", "1.0", "plus", "forward", "fwd"):
        return "+"
    if s in ("-", "-1", "-1.0", "minus", "reverse", "rev"):
        return "-"
    return "."


@router.get("")
def list_genomes(session: Session = Depends(get_session)):
    """Every species in the dataset, each with the filenames (genomes) filed under it."""
    if base_cache.genomes is not None:
        return base_cache.genomes
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
    base_cache.genomes = build_genome_list_payload(combined_table(session, "taxon_table"))
    return base_cache.genomes


@router.get("/{fname}/gini")
def genome_gini(fname: str, session: Session = Depends(get_session)):
    """The Gini index of how evenly this genome's spacer hits are spread along it (0 = evenly, towards 1 = concentrated in few places), over all of its contigs together. See stats.compute_genome_gini."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the database. Check server logs.")
    result = compute_genome_gini(session, fname)
    if result is None:
        raise HTTPException(status_code=404, detail=f"No genome named {fname!r}.")
    return result


@router.get("/{fname}/contigs")
def list_contigs(fname: str, session: Session = Depends(get_session)):
    """Every contig filed under this genome."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    sql = text(
        """
        SELECT contig_id, contig_name, contig_length, is_plasmid
        FROM contigmap_table
        WHERE fname = :fname
        ORDER BY contig_name
        """
    )
    with session.lock, db_connection() as conn:
        df = pd.read_sql(sql, conn, params={"fname": fname})

    contigs = [
        {
            "contig_id": int(row.contig_id),
            "contig_name": row.contig_name,
            "contig_length": int(row.contig_length),
            "is_plasmid": bool(row.is_plasmid) if pd.notna(row.is_plasmid) else False,
        }
        for row in df.itertuples()
    ]
    return {"fname": fname, "contigs": contigs}


def _id_key(value):
    """One canonical key for a spacer_id however it came back (int, numpy int, a float because the column had NULLs, or text), so ids from two different tables can be matched up."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _spacer_sequences(session: Session, spacer_ids) -> dict:
    """spacer_id key -> spacer sequence, for the given hits' spacers. Looked up once for the whole contig."""
    ids = [v for v in dict.fromkeys(spacer_ids) if _id_key(v) is not None]
    if not ids:
        return {}

    def lookup(where: str, values) -> dict:
        found = {}
        sql = text(f"SELECT spacer_id, spacer_seq FROM spacerseq_table WHERE {where} IN :ids").bindparams(
            bindparam("ids", expanding=True)
        )
        with session.lock, db_connection() as conn:
            for i in range(0, len(values), 500):  # stay well under SQLite's bound-variable limit
                for sid, seq in conn.execute(sql, {"ids": values[i : i + 500]}):
                    if seq is not None:
                        found[_id_key(sid)] = str(seq)
        return found

    try:
        found = lookup("spacer_id", ids)
        if not found:
            # Nothing matched. Fallback to match different types with _id_key
            found = lookup("CAST(spacer_id AS TEXT)", [str(_id_key(v)) for v in ids])
        return found
    except Exception:
        return {}


def _require_contig(session: Session, fname: str, contig_id: int) -> dict:
    """Confirms contig_id is actually filed under fname (guards against a stale/mismatched contig_id in the URL silently returning another genome's data), and returns its contig_length."""
    sql = text(
        "SELECT contig_id, contig_name, contig_length FROM contigmap_table WHERE contig_id = :contig_id AND fname = :fname"
    )
    with session.lock, db_connection() as conn:
        df = pd.read_sql(sql, conn, params={"contig_id": contig_id, "fname": fname}) # double check
    if df.empty:
        raise HTTPException(status_code=404, detail=f"Contig {contig_id} is not filed under genome {fname!r}.")
    row = df.iloc[0]
    return {"contig_id": int(row.contig_id), "contig_name": row.contig_name, "contig_length": int(row.contig_length)}


@router.get("/{fname}/contigs/{contig_id}/hits")
def contig_hit_density(fname: str, contig_id: int, session: Session = Depends(get_session)):
    """Every spacer hit landing on this single contig (graph_table.contig_id_dst = contig_id), as flat coordinates along the contig, used by the frontend to draw an IGV-style zoomable density track."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
 
    contig = _require_contig(session, fname, contig_id)
 
    # Besides the coordinates, each hit carries what a click on it shows in the genome browser: the spacer's sequence (spacerseq_table, joined on spacer_id) and where the spacer comes from (the genome whose CRISPR array holds it)
    sql = text(
        """
        SELECT g.start_hit, g.end_hit, g.spacer_id, g.strand_hit, g.auto,
               s.spacer_seq, p.src_start, p.src_end,
               src.contig_name AS src_contig, t.fname AS src_fname, t.species AS src_species
        FROM graph_table g
        LEFT JOIN spacerseq_table s ON s.spacer_id = g.spacer_id
        LEFT JOIN (
            SELECT contig_id, spacer_id, MIN(start_spacer) AS src_start, MAX(end_spacer) AS src_end
            FROM spacerinfo_table
            WHERE contig_id IN (SELECT contig_id_src FROM graph_table WHERE contig_id_dst = :contig_id)
            GROUP BY contig_id, spacer_id
        ) p ON p.contig_id = g.contig_id_src AND p.spacer_id = g.spacer_id
        LEFT JOIN contigmap_table src ON src.contig_id = g.contig_id_src
        LEFT JOIN taxon_table t ON t.fname = src.fname
        WHERE g.contig_id_dst = :contig_id
        ORDER BY g.start_hit
        """
    )
    with session.lock, db_connection() as conn:
        hits_df = pd.read_sql(sql, conn, params={"contig_id": contig_id})
 
    if len(hits_df) > 0 and hits_df["spacer_seq"].notna().sum() == 0:
        # Fallback for different data types
        by_id = _spacer_sequences(session, hits_df["spacer_id"].tolist())
        hits_df["spacer_seq"] = [by_id.get(_id_key(v)) for v in hits_df["spacer_id"]]
 
    length = contig["contig_length"]
 
    def _text(v):
        return None if pd.isna(v) else str(v)
 
    hits = [
        {
            "start": int(r.start_hit),
            "end": int(r.end_hit),
            "spacer_id": r.spacer_id,
            "spacer_seq": _text(r.spacer_seq),
            "strand": _norm_strand(r.strand_hit),
            "auto": 0 if pd.isna(r.auto) else int(r.auto),
            "src_start": None if pd.isna(r.src_start) else int(r.src_start),
            "src_end": None if pd.isna(r.src_end) else int(r.src_end),
            "src_contig": _text(r.src_contig),
            "src_fname": _text(r.src_fname),
            "src_species": _text(r.src_species),
        }
        for r in hits_df.itertuples()
    ]
    return {
        "fname": fname,
        "contig_id": contig_id,
        "contig_name": contig["contig_name"],
        "length": length,
        "hit_count": len(hits),
        "hits": hits,
    }


@router.get("/{fname}/contigs/{contig_id}/features")
def contig_features(fname: str, contig_id: int, session: Session = Depends(get_session)):
    """Every annotated feature (gff_table row) on this single contig, with its interval, strand and, where available, the feature type, gene name, and gene product -- drawn by the frontend as the genome browser's annotation track."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    contig = _require_contig(session, fname, contig_id)

    sql = text(
        """
        SELECT f.start_pos, f.end_pos, f.strand, f.feature_type, f.is_cas, f.is_acr, g.gene, p.product
        FROM gff_table f
        LEFT JOIN gene_table g ON f.gene_id = g.gene_id
        LEFT JOIN product_table p ON f.product_id = p.product_id
        WHERE f.contig_id = :contig_id
        ORDER BY f.start_pos
        """
    )
    with session.lock, db_connection() as conn:
        df = pd.read_sql(sql, conn, params={"contig_id": contig_id})

    features = [
        {
            "start": int(row.start_pos),
            "end": int(row.end_pos),
            "strand": _norm_strand(row.strand),
            "feature_type": row.feature_type if pd.notna(row.feature_type) else None,
            "gene": row.gene if pd.notna(row.gene) else None,
            "product": row.product if pd.notna(row.product) else None,
            "is_cas": int(row.is_cas) if pd.notna(row.is_cas) else 0,
            "is_acr": int(row.is_acr) if pd.notna(row.is_acr) else 0,
        }
        for row in df.itertuples()
    ]
    return {"fname": fname, "contig_id": contig_id, "contig_name": contig["contig_name"], "features": features}


def _build_arrays(rows, contig_length: int) -> list:
    """Turns a contig's spacerinfo rows (array_id, start_spacer, end_spacer, spacer_id, spacer_seq, rep_seq, array_type) into one entry per CRISPR array: its type, its extent, its spacers and its repeats."""
    by_array: dict = {}
    array_types: dict = {}
    for array_id, start, end, spacer_id, spacer_seq, rep_seq, array_type in rows:
        by_array.setdefault(array_id, {})[(start, end)] = (spacer_id, spacer_seq, rep_seq)  # dict: drops duplicated rows
        array_types[array_id] = array_type  # one type per array (build_spacers_table types each array once)

    arrays = []
    for array_id, spacer_map in by_array.items():
        spacers = sorted(spacer_map.items())  # [((start, end), (spacer_id, spacer_seq, rep_seq)), ...]
        rep_len = next((len(rs) for _, (_, _, rs) in spacers if rs), None)

        repeats = []
        for ((_, prev_end), (_, _, prev_rep)), ((next_start, _), (_, _, next_rep)) in zip(spacers, spacers[1:]):
            if next_start - 1 >= prev_end + 1:
                repeats.append({"start": prev_end + 1, "end": next_start - 1, "seq": prev_rep or next_rep})
        (first_start, _), (_, _, first_rep) = spacers[0]
        (_, last_end), (_, _, last_rep) = spacers[-1]
        if rep_len:
            lead_start = max(1, first_start - rep_len)
            if first_start - 1 >= lead_start:
                repeats.append({"start": lead_start, "end": first_start - 1, "seq": first_rep})
            trail_end = min(contig_length, last_end + rep_len) if contig_length > 0 else last_end + rep_len
            if trail_end >= last_end + 1:
                repeats.append({"start": last_end + 1, "end": trail_end, "seq": last_rep})
        repeats.sort(key=lambda r: r["start"])

        extent_start = min([first_start] + [r["start"] for r in repeats])
        extent_end = max([last_end] + [r["end"] for r in repeats])
        arrays.append(
            {
                "array_id": array_id,
                "array_type": array_types[array_id],
                "start": extent_start,
                "end": extent_end,
                "spacers": [
                    {"start": s, "end": e, "spacer_id": sid, "spacer_seq": sseq}
                    for (s, e), (sid, sseq, _) in spacers
                ],
                "repeats": repeats,
            }
        )
    arrays.sort(key=lambda a: a["start"])
    return arrays


@router.get("/{fname}/contigs/{contig_id}/arrays")
def contig_arrays(fname: str, contig_id: int, session: Session = Depends(get_session)):
    """The CRISPR arrays sitting on this single contig (spacerinfo_table rows with contig_id = contig_id): for each array its extent, its spacers (with their sequences) and its repeats (with their sequences), drawn by the frontend as the genome browser's array track. See _build_arrays for how the repeats are derived."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    contig = _require_contig(session, fname, contig_id)

    def _rows_sql(with_spacer_seq: bool, with_rep_seq: bool, as_text: bool = False):
        spacer_on = "CAST(s.spacer_id AS TEXT) = CAST(si.spacer_id AS TEXT)" if as_text else "s.spacer_id = si.spacer_id"
        rep_on = "CAST(r.rep_id AS TEXT) = CAST(si.rep_id AS TEXT)" if as_text else "r.rep_id = si.rep_id"
        spacer_col = "s.spacer_seq AS spacer_seq" if with_spacer_seq else "NULL AS spacer_seq"
        rep_col = "r.rep_seq AS rep_seq" if with_rep_seq else "NULL AS rep_seq"
        spacer_join = f"LEFT JOIN spacerseq_table s ON {spacer_on}" if with_spacer_seq else ""
        rep_join = f"LEFT JOIN repseq_table r ON {rep_on}" if with_rep_seq else ""
        return text(
            f"""
            SELECT si.array_id, si.start_spacer, si.end_spacer, si.spacer_id, {spacer_col}, {rep_col}, si.array_type
            FROM spacerinfo_table si
            {spacer_join}
            {rep_join}
            WHERE si.contig_id = :contig_id
            ORDER BY si.array_id, si.start_spacer
            """
        )

    columns = ["array_id", "start_spacer", "end_spacer", "spacer_id", "spacer_seq", "rep_seq", "array_type"]
    with_spacer_seq, with_rep_seq, as_text = True, True, False
    while True:
        try:
            with session.lock, db_connection() as conn:
                df = pd.read_sql(_rows_sql(with_spacer_seq, with_rep_seq, as_text), conn, params={"contig_id": contig_id})
        except (OperationalError, pd.errors.DatabaseError) as exc:
            msg = str(exc)
            if with_spacer_seq and "spacerseq_table" in msg:
                logger.warning("spacerseq_table is not available; showing array spacers without sequences.")
                with_spacer_seq = False
            elif with_rep_seq and "repseq_table" in msg:
                logger.warning("repseq_table is not available; showing arrays without repeat sequences.")
                with_rep_seq = False
            elif "spacerinfo_table" in msg:
                logger.warning("spacerinfo_table is not available; no CRISPR arrays to show.")
                df = pd.DataFrame(columns=columns)
                break
            else:
                raise
            continue
        # Not one sequence found although there are rows: retry once comparing the ids as text.
        missing_spacers = with_spacer_seq and len(df) > 0 and df["spacer_seq"].notna().sum() == 0
        missing_reps = with_rep_seq and len(df) > 0 and df["rep_seq"].notna().sum() == 0
        if (missing_spacers or missing_reps) and not as_text:
            as_text = True
            continue
        break

    df = df.dropna(subset=["start_spacer", "end_spacer"])

    def _text(v):
        return None if v is None or pd.isna(v) else str(v)

    rows = [
        (
            _id_key(r.array_id),
            int(min(r.start_spacer, r.end_spacer)),
            int(max(r.start_spacer, r.end_spacer)),
            _id_key(r.spacer_id),
            _text(r.spacer_seq),
            _text(r.rep_seq),
            _text(r.array_type),
        )
        for r in df.itertuples()
    ]
    arrays = _build_arrays(rows, contig["contig_length"])
    return {"fname": fname, "contig_id": contig_id, "contig_name": contig["contig_name"], "arrays": arrays}

import numpy as np
import pandas as pd
from sqlalchemy import bindparam, text

from .config import VISIBLE_HITS, GINI_BIN_SIZE
from .db import db_connection


def _fname_filter(allowed_fnames): # to dynamically filter queried accessions
    """Returns a (sql_fragment, needs_bindparam) pair restricting both endpoints of an edge to `allowed_fnames`."""
    if allowed_fnames is None:
        return "", False
    return "AND cm_src.fname IN :allowed_fnames AND cm_dst.fname IN :allowed_fnames", True


def _run(session, sql: str, allowed_fnames) -> pd.DataFrame:
    """Runs a chart-stats query against the main dataset, binding
    `allowed_fnames` as an expanding IN-list parameter when present."""
    stmt = text(sql)
    params = {}
    if allowed_fnames is not None:
        stmt = stmt.bindparams(bindparam("allowed_fnames", expanding=True))
        params["allowed_fnames"] = list(allowed_fnames)
    with session.lock, db_connection() as conn:
        return pd.read_sql(stmt, conn, params=params)


def all_feature_types(session) -> list:
    """Every distinct feature_type in the full dataset."""
    sql = "SELECT DISTINCT feature_type FROM gff_table WHERE feature_type IS NOT NULL ORDER BY feature_type"
    with session.lock, db_connection() as conn:
        df = pd.read_sql(text(sql), conn)
    return df["feature_type"].tolist()


def compute_phage_stats(session, allowed_fnames) -> pd.DataFrame:
    """Counts how many spacer hits land on a phage-related gene versus everything else. Only hits on ANNOTATED genomes (taxon_table.is_annotated = 1) are counted."""
    empty = pd.DataFrame({"category": ["phage genes", "other features"], "count": [0, 0]})
    if allowed_fnames is not None and not allowed_fnames:
        return empty

    filter_sql, _ = _fname_filter(allowed_fnames)
    sql = f"""
        SELECT
            CASE WHEN f.is_phage = 1 THEN 'phage genes' ELSE 'other features' END AS category,
            COUNT(*) AS count
        FROM {VISIBLE_HITS} p
        JOIN contigmap_table cm_src ON p.contig_id_src = cm_src.contig_id
        JOIN contigmap_table cm_dst ON p.contig_id_dst = cm_dst.contig_id
        JOIN taxon_table t_dst ON t_dst.fname = cm_dst.fname AND t_dst.is_annotated = 1
        LEFT JOIN gff_table f
          ON p.contig_id_dst = f.contig_id AND p.bin_id = f.bin_id
         AND p.start_hit <= f.end_pos AND p.end_hit >= f.start_pos
        WHERE 1 = 1 {filter_sql}
        GROUP BY category
    """
    result = _run(session, sql, allowed_fnames)
    merged = pd.DataFrame({"category": ["phage genes", "other features"]}).merge(result, on="category", how="left")
    merged["count"] = merged["count"].fillna(0).astype(int)
    return merged


def compute_hit_feature_counts(session, allowed_fnames) -> pd.DataFrame:
    """Counts, per feature_type, how many DISTINCT features are hit by at least one spacer (a feature hit by multiple spacers still only counts once), plus a 'unknown' bucket of spacer hits that didn't land on any annotated feature at all. Only hits on ANNOTATED genomes (taxon_table.is_annotated = 1) are counted."""
    empty = pd.DataFrame(columns=["feature_type", "count"])
    if allowed_fnames is not None and not allowed_fnames:
        return empty

    filter_sql, _ = _fname_filter(allowed_fnames)
    sql = f"""
        SELECT
            COALESCE(feature_type, 'unknown') AS feature_type,
            COUNT(COALESCE(
                feature_key,
                'edge:' || contig_id_src || ':' || contig_id_dst || ':' || spacer_id || ':' || start_hit || ':' || end_hit
            )) AS count
        FROM (
            SELECT
                p.contig_id_src, p.contig_id_dst, p.spacer_id, p.start_hit, p.end_hit,
                f.feature_type,
                f.contig_id || ':' || f.feature_type || ':' || f.start_pos || ':' || f.end_pos || ':' || f.strand AS feature_key
            FROM {VISIBLE_HITS} p
            JOIN contigmap_table cm_src ON p.contig_id_src = cm_src.contig_id
            JOIN contigmap_table cm_dst ON p.contig_id_dst = cm_dst.contig_id
            JOIN taxon_table t_dst ON t_dst.fname = cm_dst.fname AND t_dst.is_annotated = 1
            LEFT JOIN gff_table f
              ON p.contig_id_dst = f.contig_id AND p.bin_id = f.bin_id
             AND p.start_hit <= f.end_pos AND p.end_hit >= f.start_pos
            WHERE 1 = 1 {filter_sql}
        )
        GROUP BY feature_type
    """
    return _run(session, sql, allowed_fnames)


def compute_genome_array_counts(session) -> pd.DataFrame:
    """One row per genome: (fname, species, n_arrays), where n_arrays is a distinct (contig_id, array_id) pair in spacerinfo_table."""
    sql = """
        SELECT
            t.fname,
            t.species,
            COUNT(DISTINCT cm.contig_id || ':' || si.array_id) AS n_arrays
        FROM taxon_table t
        LEFT JOIN contigmap_table  cm ON cm.fname = t.fname
        LEFT JOIN spacerinfo_table si ON si.contig_id = cm.contig_id
        GROUP BY t.fname, t.species
    """
    with session.lock, db_connection() as conn:
        return pd.read_sql(text(sql), conn)


def _species_array_stats(per_genome: pd.DataFrame) -> pd.DataFrame:
    """Aggregates per-genome array counts into one row per species and compute average n_arrays."""
    by_species = per_genome.groupby("species", dropna=False)
    out = by_species.agg(
        n_genomes=("fname", "size"),
        total_arrays=("n_arrays", "sum"),
        max_arrays=("n_arrays", "max"),
    )
    with_array = per_genome[per_genome["n_arrays"] > 0].groupby("species", dropna=False)["n_arrays"]
    out["n_genomes_with_array"] = with_array.size().reindex(out.index).fillna(0).astype(int)
    # Mean among the genomes that have at least one array; NaN if there is none.
    out["avg_arrays_per_genome_with_array"] = with_array.mean().reindex(out.index)
    return out


def summarize_arrays_by_species(per_genome: pd.DataFrame, allowed_fnames) -> list:
    """The arrays-per-species chart's rows. A selection never adds or removes species, but it re-sorts them and changes what is highlighted:

      * a species with at least one selected genome is `in_selection`, comes
        FIRST in the chart, and its numbers are computed over the selected
        genomes only;
      * every other species follows, keeps its full-dataset numbers and is
        flagged not `in_selection`, for the frontend to fade.

    Within each of the two groups the order is alphabetical."""
    # A genome with no species recorded still has to appear somewhere.
    per_genome = per_genome.assign(species=per_genome["species"].fillna("unknown"))
    full = _species_array_stats(per_genome)
    # Alphabetical by name (case-insensitive)
    full = (
        full.reset_index()
        .sort_values("species", key=lambda names: names.str.casefold(), kind="mergesort")
        .set_index("species")
    )

    if allowed_fnames is None:
        selected = full
    else:
        selected = _species_array_stats(per_genome[per_genome["fname"].isin(list(allowed_fnames))])

    rows = []
    for species in full.index:
        in_selection = allowed_fnames is None or species in selected.index
        src = selected.loc[species] if in_selection else full.loc[species]
        avg = src["avg_arrays_per_genome_with_array"]
        rows.append(
            {
                "species": species,
                "n_genomes": int(src["n_genomes"]),
                "n_genomes_with_array": int(src["n_genomes_with_array"]),
                "total_arrays": int(src["total_arrays"]),
                "avg_arrays_per_genome_with_array": None if pd.isna(avg) else float(avg),
                "max_arrays": int(src["max_arrays"]),
                "in_selection": bool(in_selection),
            }
        )
    # The queried species come first, but inside each of the two groups the species stay alphabetical
    rows.sort(key=lambda r: not r["in_selection"])
    return rows


# Gini index of a genome's spacer-hit concentration
def gini(counts):
    """Gini index of non-negative counts: 0 = perfectly even, approaching 1 = all concentrated in a few places. NaN if there are no counts or they sum to zero (undefined)."""
    x = np.sort(np.asarray(counts, dtype=float))
    n, total = len(x), x.sum()
    if total == 0 or n == 0:
        return np.nan
    i = np.arange(1, n + 1)
    return 2.0 * np.sum(i * x) / (n * total) - (n + 1.0) / n


def compute_genome_gini(session, fname: str, bin_size: int = GINI_BIN_SIZE):
    """How unevenly the spacer hits landing on one genome are spread along it.
    A genome is the concatenation of its contigs, each cut into bins of
    `bin_size` bp (the last bin of a contig is simply shorter). A hit is
    counted in the bin its start falls in. Gini is None if the genome has no hits.
    """
    contigs_sql = text("SELECT contig_id, contig_length FROM contigmap_table WHERE fname = :fname ORDER BY contig_id")
    hits_sql = text( # include auto-hits
        f"""
        SELECT g.contig_id_dst AS contig_id, CAST(g.start_hit AS INTEGER) / :bin AS bin, COUNT(*) AS n
        FROM graph_table g
        WHERE g.contig_id_dst IN (SELECT contig_id FROM contigmap_table WHERE fname = :fname)
        GROUP BY g.contig_id_dst, bin
        """
    )
    with session.lock, db_connection() as conn:
        contigs = pd.read_sql(contigs_sql, conn, params={"fname": fname})
        if contigs.empty:
            return None
        hits = pd.read_sql(hits_sql, conn, params={"fname": fname, "bin": bin_size})

    # One slot per bin across all the genome's contigs, laid end to end.
    lengths = contigs["contig_length"].fillna(0).astype(int).to_numpy()
    n_bins_per_contig = np.ceil(lengths / bin_size).astype(int)
    offsets = dict(zip(contigs["contig_id"].astype(int), np.concatenate([[0], np.cumsum(n_bins_per_contig)[:-1]])))
    n_bins_of = dict(zip(contigs["contig_id"].astype(int), n_bins_per_contig))
    counts = np.zeros(int(n_bins_per_contig.sum()))

    for contig_id, b, n in zip(hits["contig_id"], hits["bin"], hits["n"]):
        if pd.isna(b):
            continue
        contig_id, b = int(contig_id), int(b)
        if 0 <= b < n_bins_of[contig_id]:  # a hit past the end of its contig has no bin
            counts[offsets[contig_id] + b] += n

    n_hits = int(counts.sum())
    value = gini(counts) if n_hits >= 1 else np.nan
    return {
        "fname": fname,
        "gini": None if np.isnan(value) else float(value),
        "n_hits": n_hits,
        "n_bins": int(len(counts)),
        "n_contigs": int(len(contigs)),
        "genome_len": int(lengths.sum()),
        "bin_size": int(bin_size),
    }

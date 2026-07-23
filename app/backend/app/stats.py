import pandas as pd
from sqlalchemy import bindparam, text


def _fname_filter(allowed_fnames):
    """Returns a (sql_fragment, needs_bindparam) pair restricting both endpoints of an edge to `allowed_fnames`.
    `allowed_fnames=None` means that there is no filter, full dataset showed.
    An empty-but-not-None collection means that the query matched zero genomes."""
    if allowed_fnames is None:
        return "", False
    return "AND p.fname_src IN :allowed_fnames AND p.fname_dst IN :allowed_fnames", True


def _run(session, sql: str, allowed_fnames) -> pd.DataFrame:
    """Runs a chart-stats query against the main dataset, binding
    `allowed_fnames` as an expanding IN-list parameter when present."""
    stmt = text(sql)
    params = {}
    if allowed_fnames is not None:
        stmt = stmt.bindparams(bindparam("allowed_fnames", expanding=True))
        params["allowed_fnames"] = list(allowed_fnames)
    with session.lock, session.engine.connect() as conn:
        return pd.read_sql(stmt, conn, params=params)


def all_feature_types(session) -> list:
    """Every distinct feature_type in the full dataset --
    used to fix the feature-type chart's x-axis so a type with zero
    hits in the current filter still shows up as an empty bar.
    """
    sql = "SELECT DISTINCT feature_type FROM gff_table WHERE feature_type IS NOT NULL ORDER BY feature_type"
    with session.lock, session.engine.connect() as conn:
        df = pd.read_sql(text(sql), conn)
    return df["feature_type"].tolist()


def compute_phage_stats(session, allowed_fnames) -> pd.DataFrame:
    """Counts how many spacer hits land on a phage-related gene
    versus everything else."""
    empty = pd.DataFrame({"category": ["Phage genes", "Other features"], "count": [0, 0]})
    if allowed_fnames is not None and not allowed_fnames:
        return empty

    filter_sql, _ = _fname_filter(allowed_fnames)
    sql = f"""
        SELECT
          CASE WHEN f.is_phage = 1
               THEN 'Phage genes' ELSE 'Other features' END AS category,
          COUNT(*) AS count
        FROM graph_table p
        JOIN gff_table f ON p.fname_dst = f.fname AND p.bin_id = f.bin_id
        WHERE p.start_hit <= f.end_pos AND p.end_hit >= f.start_pos
        {filter_sql}
        GROUP BY category
    """
    result = _run(session, sql, allowed_fnames)
    merged = pd.DataFrame({"category": ["Phage genes", "Other features"]}).merge(result, on="category", how="left")
    merged["count"] = merged["count"].fillna(0).astype(int)
    return merged


def compute_hit_feature_counts(session, allowed_fnames) -> pd.DataFrame:
    """Counts, per feature_type, how many DISTINCT features are hit by
    at least one spacer (a feature hit by multiple spacers still only
    counts once), plus a 'none' bucket: spacer hits that didn't land on
    any annotated feature at all.
    """
    empty = pd.DataFrame(columns=["feature_type", "count"])
    if allowed_fnames is not None and not allowed_fnames:
        return empty

    filter_sql, _ = _fname_filter(allowed_fnames)
    sql = f"""
        SELECT
            COALESCE(feature_type, 'none') AS feature_type,
            COUNT(DISTINCT COALESCE(
                feature_key,
                'edge:' || fname_src || ':' || fname_dst || ':' || spacer_id || ':' || start_hit || ':' || end_hit
            )) AS count
        FROM (
            SELECT
                p.fname_src, p.fname_dst, p.spacer_id, p.start_hit, p.end_hit,
                f.feature_type,
                f.fname || ':' || f.seqid || ':' || f.feature_type || ':' || f.start_pos || ':' || f.end_pos || ':' || f.strand AS feature_key
            FROM graph_table p
            LEFT JOIN gff_table f
              ON p.fname_dst = f.fname AND p.bin_id = f.bin_id
             AND p.start_hit <= f.end_pos AND p.end_hit >= f.start_pos
            WHERE 1 = 1 {filter_sql}
        )
        GROUP BY feature_type
    """
    return _run(session, sql, allowed_fnames)
import logging
import time

import pandas as pd

from .graph_utils import compute_partition_stats
from .stats import all_feature_types, compute_hit_feature_counts, compute_phage_stats

logger = logging.getLogger(__name__)


def df_to_records(df: pd.DataFrame) -> list:
    """Swap NaN for None so the result is parseable by the browser's JSON.parse."""
    return df.astype(object).where(pd.notnull(df), None).to_dict(orient="records")


def build_network_payload(ctx: dict) -> dict:
    """Turns a compute_display_context() result into the /api/network
    response shape.
    """
    G = ctx["G"]
    stats = compute_partition_stats(ctx["stats_G"], attr="species")

    nodes = [
        {
            "id": n,
            "genus": data.get("genus", "unknown"),
            "species": data.get("species", "unknown"),
        }
        for n, data in G.nodes(data=True)
    ]
    edges = [
        {"source": u, "target": v, "weight": data.get("weight", 1)}
        for u, v, data in G.edges(data=True)
    ]

    return {
        "filtered": ctx["selected_fnames"] is not None,
        "selected_count": len(ctx["selected_fnames"]) if ctx["selected_fnames"] is not None else None,
        "warning": ctx["warning"],
        "nodes": nodes,
        "edges": edges,
        "stats": stats,
    }


def build_feature_type_payload(session, ctx: dict) -> dict:
    """Turns compute_display_context()'s selection state, plus the
    session's own SQL-pushdown stats (see stats.py), into the
    /api/charts/feature-types response shape.
    """
    allowed_fnames = ctx["selected_fnames"]

    t0 = time.monotonic()
    feature_types = all_feature_types(session)
    logger.info("  all_feature_types query: %.1fs", time.monotonic() - t0)
    categories = feature_types + ["none"]

    t0 = time.monotonic()
    counts_df = compute_hit_feature_counts(session, allowed_fnames)
    logger.info("  compute_hit_feature_counts query: %.1fs", time.monotonic() - t0)
    counts_map = dict(zip(counts_df["feature_type"], counts_df["count"])) if not counts_df.empty else {}
    data = [{"feature_type": cat, "count": int(counts_map.get(cat, 0))} for cat in categories]

    return {
        "data": data,
        "filtered": allowed_fnames is not None,
        "genome_count": len(allowed_fnames) if allowed_fnames is not None else len(ctx["taxon_df"]),
    }


def build_phage_payload(session, ctx: dict) -> dict:
    """Turns compute_display_context()'s selection state, plus the
    session's own SQL-pushdown stats, into the /api/charts/phage
    response shape.
    """
    allowed_fnames = ctx["selected_fnames"]
    df = compute_phage_stats(session, allowed_fnames)
    return {"data": df.to_dict(orient="records")}
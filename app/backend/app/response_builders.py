import logging
import time

import pandas as pd

from .graph_utils import compute_partition_stats
from .stats import all_feature_types, compute_hit_feature_counts, compute_phage_stats, summarize_arrays_by_species

logger = logging.getLogger(__name__)


def df_to_records(df: pd.DataFrame) -> list:
    """Swap NaN for None so the result is parseable by the browser's JSON.parse."""
    return df.astype(object).where(pd.notnull(df), None).to_dict(orient="records")


def _undirected_edges(G) -> list:
    """The edges the network plot draws: one per pair of genomes, whose weight is the hits A -> B plus the hits B -> A."""
    summed = {}
    for u, v, data in G.edges(data=True):
        key = (u, v) if str(u) <= str(v) else (v, u)
        summed[key] = summed.get(key, 0) + data.get("weight", 1)
    return [{"source": a, "target": b, "weight": w} for (a, b), w in summed.items()]


def build_network_payload(ctx: dict) -> dict:
    """Turns a compute_display_context() result into the /api/network response shape."""
    G = ctx["G"]
    stats = compute_partition_stats(ctx["stats_G"], attr="species")

    nodes = [
        {
            "id": n,
            "phylum": data.get("phylum", "unknown"),
            "genus": data.get("genus", "unknown"),
            "species": data.get("species", "unknown"),
        }
        for n, data in G.nodes(data=True)
    ]
    edges = _undirected_edges(G)

    return {
        "filtered": ctx["selected_fnames"] is not None,
        "filter_source": ctx.get("filter_source"),  # "query" | "selection" | None
        "plasmid_only": ctx.get("plasmid_only", False),
        "selected_count": len(ctx["selected_fnames"]) if ctx["selected_fnames"] is not None else None,
        "warning": ctx["warning"],
        "nodes": nodes,
        "edges": edges,
        "stats": stats,
    }


def build_feature_type_payload(session, ctx: dict) -> dict:
    """Turns compute_display_context()'s selection state, plus the session's own SQL-pushdown stats (see stats.py), into the /api/charts/feature-types response shape."""
    allowed_fnames = ctx["selected_fnames"]

    t0 = time.monotonic()
    feature_types = all_feature_types(session)
    logger.info("  all_feature_types query: %.1fs", time.monotonic() - t0)
    categories = feature_types + ["unknown"] # add for the bar chart

    t0 = time.monotonic()
    counts_df = compute_hit_feature_counts(session, allowed_fnames)
    logger.info("  compute_hit_feature_counts query: %.1fs", time.monotonic() - t0)
    counts_map = dict(zip(counts_df["feature_type"], counts_df["count"])) if not counts_df.empty else {}
    data = [{"feature_type": cat, "count": int(counts_map.get(cat, 0))} for cat in categories]

    return {
        "data": data,
        "filtered": allowed_fnames is not None,
        "genome_count": _annotated_count(ctx), # number of annotated genomes
    }


def _annotated_count(ctx: dict) -> int:
    """How many of the genomes are annotated."""
    taxon_df = ctx["taxon_df"]
    annotated = taxon_df[taxon_df["is_annotated"] == 1]
    allowed = ctx["selected_fnames"]
    return len(annotated) if allowed is None else int(annotated["fname"].isin(list(allowed)).sum())


def build_phage_payload(session, ctx: dict) -> dict:
    """Turns compute_display_context()'s selection state, plus the session's own SQL-pushdown stats, into the /api/charts/phage response shape."""
    allowed_fnames = ctx["selected_fnames"]
    df = compute_phage_stats(session, allowed_fnames)
    return {"data": df.to_dict(orient="records")}


def build_array_payload(per_genome, allowed_fnames) -> dict:
    """The /api/charts/arrays response to compute the average n_arrays per species"""
    rows = summarize_arrays_by_species(per_genome, allowed_fnames)
    return {
        "data": rows,
        "filtered": allowed_fnames is not None,
        "genome_count": len(allowed_fnames) if allowed_fnames is not None else len(per_genome),
        "species_in_selection": sum(1 for r in rows if r["in_selection"]),
        "species_total": len(rows),
        "species_with_array": int(per_genome.loc[per_genome["n_arrays"] > 0, "species"].nunique()),
    }


def build_genome_list_payload(taxon_df) -> dict:
    """The /api/genomes response: every species in the dataset, each with the filenames (genomes) filed under it."""
    species_list = []
    df = taxon_df.copy()
    if "is_ref" not in df.columns:
        df["is_ref"] = 0
    df["is_ref"] = df["is_ref"].fillna(0).astype(int)
    # Reference genome(s) first, then the rest alphabetically.
    df = df.sort_values(["is_ref", "fname"], ascending=[False, True])
    for species, group in df.groupby("species", sort=True):
        species_list.append(
            {
                "species": species,
                "filenames": group["fname"].tolist(),
                "references": group.loc[group["is_ref"] == 1, "fname"].tolist(),
            }
        )
    species_list.sort(key=lambda s: s["species"])
    return {"species": species_list}

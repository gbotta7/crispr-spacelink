import math
import os

import networkx as nx
import numpy as np
import pandas as pd

MAX_GRAPH_NODES = int(os.environ.get("PANBAC_MAX_GRAPH_NODES", "100000")) # number of edges is the main problem, not really nodes


def _contig_to_fname_map(contigmap_df) -> dict:
    """contig_id -> fname lookup."""
    if contigmap_df is None or contigmap_df.empty:
        return {}
    return dict(zip(contigmap_df["contig_id"], contigmap_df["fname"]))


def attach_fnames_to_graph(graph_df, contigmap_df):
    """Adds fname_src/fname_dst columns to a graph_table dataframe (which only carries contig_id_src/contig_id_dst) by mapping each contig back to its genome via contigmap_df.
    """
    if graph_df is None or graph_df.empty:
        out = graph_df.copy() if graph_df is not None else pd.DataFrame()
        out["fname_src"] = pd.Series(dtype=object)
        out["fname_dst"] = pd.Series(dtype=object)
        return out

    contig_to_fname = _contig_to_fname_map(contigmap_df)
    out = graph_df.copy()
    out["fname_src"] = out["contig_id_src"].map(contig_to_fname)
    out["fname_dst"] = out["contig_id_dst"].map(contig_to_fname)

    unmapped = out["fname_src"].isna() | out["fname_dst"].isna()
    if unmapped.any():
        # Should not happen given the FK from graph_table to contigmap_table
        out = out[~unmapped]

    return out


def extract_query_fnames(df, taxon_df=None, contigmap_df=None):
    """Pulls the set of genome fnames referenced by a query result. Direct identifier columns (fname, fname_src, fname_dst) are used as-is. Indirect columns are resolved back to fnames via a lookup: species/genus through taxon_df, contig_id/contig_id_src/contig_id_dst through contigmap_df. Returns None if the result doesn't reference any genomes at all, so callers know to fall back to showing everything."""
    if df is None or df.empty:
        return None
    cols = set(df.columns)
    fnames = set()

    if "fname" in cols:
        fnames |= set(df["fname"].dropna().unique())
    if "fname_src" in cols:
        fnames |= set(df["fname_src"].dropna().unique())
    if "fname_dst" in cols:
        fnames |= set(df["fname_dst"].dropna().unique())

    if "species" in cols and taxon_df is not None and not taxon_df.empty:
        species_vals = set(df["species"].dropna().unique())
        fnames |= set(taxon_df.loc[taxon_df["species"].isin(species_vals), "fname"])
    if "genus" in cols and taxon_df is not None and not taxon_df.empty:
        org_vals = set(df["genus"].dropna().unique())
        fnames |= set(taxon_df.loc[taxon_df["genus"].isin(org_vals), "fname"])

    if contigmap_df is not None and not contigmap_df.empty:
        contig_to_fname = _contig_to_fname_map(contigmap_df)
        for col in ("contig_id", "contig_id_src", "contig_id_dst"):
            if col in cols:
                contig_vals = set(df[col].dropna().unique())
                fnames |= {contig_to_fname[c] for c in contig_vals if c in contig_to_fname}

    return fnames or None


def fnames_for_taxon_selection(taxon_df, genera, species, phyla):
    """Genome fnames whose genus is in `genera` OR whose species is in
    `species` or whose phylum is in `phyla`. The picks accumulate, so this is a union."""
    if taxon_df is None or taxon_df.empty or not (genera or species or phyla):
        return None
    mask = taxon_df["genus"].isin(list(genera)) | taxon_df["species"].isin(list(species)) | taxon_df["phylum"].isin(list(phyla))
    return set(taxon_df.loc[mask, "fname"]) or None


def resolve_selected_fnames(session, taxon_df, contigmap_df):
    """Which genomes the views should be narrowed to, and why: returns (fnames, source) with source "query", "selection" or None (None => show everything)."""
    from_query = extract_query_fnames(session.last_query_result, taxon_df=taxon_df, contigmap_df=contigmap_df)
    if from_query:
        return from_query, "query"
    genera, species, phyla = session.taxon_selection
    from_selection = fnames_for_taxon_selection(taxon_df, genera, species, phyla)
    if from_selection:
        return from_selection, "selection"
    return None, None


def filter_plasmid_hits(graph_df, contigmap_df):
    """Keeps only the spacer hits that land on a plasmid contig (contigmap_table.is_plasmid = 1)."""
    if graph_df is None or graph_df.empty:
        return graph_df
    if contigmap_df is None or contigmap_df.empty or "is_plasmid" not in contigmap_df.columns:
        return graph_df.iloc[0:0]
    is_plasmid = pd.to_numeric(contigmap_df["is_plasmid"], errors="coerce") == 1 # coerce set unparsable values to NaN
    plasmid_contigs = set(contigmap_df.loc[is_plasmid, "contig_id"])
    return graph_df[graph_df["contig_id_dst"].isin(plasmid_contigs)]


def filter_for_selection(taxon_df, graph_df, fnames):
    """Restricts the taxon/graph data to only the genomes referenced by a query result -- nodes matching `fnames`, and only edges where both endpoints are in `fnames`."""
    if not fnames:
        return taxon_df, graph_df
    taxon_f = taxon_df[taxon_df["fname"].isin(fnames)]
    graph_f = graph_df[
        graph_df["fname_src"].isin(fnames) & graph_df["fname_dst"].isin(fnames)
    ]
    return taxon_f, graph_f


def _downsample_proportional(taxon_df, target_n, group_col="genus", seed=42):
    """Deterministically samples down to `target_n` genomes, preserving each group's share."""
    total = len(taxon_df)
    if total <= target_n:
        return taxon_df

    groups = taxon_df.groupby(taxon_df[group_col].fillna("unknown"))
    sizes = groups.size()
    raw_shares = sizes / total * target_n
    base_counts = np.floor(raw_shares).astype(int)
    remainder = target_n - int(base_counts.sum())
    fractional = (raw_shares - base_counts).sort_values(ascending=False)
    bumped = set(fractional.index[:remainder])
    counts = {g: int(base_counts[g]) + (1 if g in bumped else 0) for g in sizes.index}

    rng = np.random.RandomState(seed)
    sampled_parts = []
    for group_key, group_df in groups:
        n = min(counts.get(group_key, 0), len(group_df))
        if n > 0:
            sampled_parts.append(group_df.sample(n=n, random_state=rng))
    return pd.concat(sampled_parts) if sampled_parts else taxon_df.iloc[0:0]


def _cap_by_connectivity(taxon_df, graph_df):
    """If the selection is huge, downsample to MAX_GRAPH_NODES genomes via _downsample_proportional, stratified by species."""
    if graph_df is not None and not graph_df.empty:
        linked = set(graph_df["fname_src"]) | set(graph_df["fname_dst"])
        taxon_df = taxon_df[taxon_df["fname"].isin(linked)]
    else:
        taxon_df = taxon_df.iloc[0:0]

    if len(taxon_df) <= MAX_GRAPH_NODES:
        return taxon_df, graph_df, None

    warning = f"{len(taxon_df)} genomes with at least one spacer hit matched -- showing a proportionally sampled {MAX_GRAPH_NODES} to keep the network responsive (each species, and therefore each genus, keeps roughly its original share of the total)."
    sampled_taxon = _downsample_proportional(taxon_df, MAX_GRAPH_NODES, group_col="species")
    sampled_fnames = set(sampled_taxon["fname"])
    sampled_graph = graph_df[
        graph_df["fname_src"].isin(sampled_fnames) & graph_df["fname_dst"].isin(sampled_fnames)
    ]
    return sampled_taxon, sampled_graph, warning

def _weighted_attribute_assortativity(G: nx.DiGraph, attribute: str):
    """Weighted analogue of nx.attribute_assortativity_coefficient. This reimplements the formula (Newman 2003, Eq. 2: (trace(M) - sum(rowsum*colsum)) / (1 - sum(rowsum*colsum))) with the mixing matrix M built from summed edge weigths instead of edge counts, so a genome pair connected by many spacer hits counts proportionally more than one connected by a single hit. Returns None for degenerate cases."""
    categories = sorted({data.get(attribute) for _, data in G.nodes(data=True)})
    if len(categories) < 2:
        return None
    index = {c: i for i, c in enumerate(categories)}
    n = len(categories)

    M = np.zeros((n, n))
    total_weight = 0.0
    for u, v, data in G.edges(data=True):
        w = data.get("weight", 1)
        i = index[G.nodes[u].get(attribute)]
        j = index[G.nodes[v].get(attribute)]
        M[i, j] += w
        total_weight += w

    if total_weight == 0:
        return None

    M = M / total_weight
    row_sums = M.sum(axis=1)
    col_sums = M.sum(axis=0)
    trace = float(np.trace(M))
    sum_products = float((row_sums * col_sums).sum())

    denom = 1 - sum_products
    if denom == 0:
        return None
    return (trace - sum_products) / denom

def build_digraph(taxon_df, graph_df) -> nx.DiGraph: # directed to compute assortativity, collapse to undirected in response_builder.py before sending to frontend to display
    """Genomes as nodes (carrying phylum/genus/species), aggregated CRISPR-spacer hit counts (bidirectional) as edge weights. Nodes with no edges (in or out) are dropped."""
    G = nx.DiGraph()

    if not taxon_df.empty:
        fnames = taxon_df["fname"].tolist()
        phyla = taxon_df["phylum"].tolist()
        orgs = taxon_df["genus"].tolist()
        species = taxon_df["species"].tolist()
        G.add_nodes_from(
            (fname, {"phylum": phylum or "unknown", "genus": org or "unknown", "species": sp or "unknown"})
            for fname, phylum, org, sp in zip(fnames, phyla, orgs, species)
        )

    if not graph_df.empty:
        agg = (
            graph_df.groupby(["fname_src", "fname_dst"])
            .size()
            .reset_index(name="n_hits")
        )
        srcs = agg["fname_src"].tolist()
        dsts = agg["fname_dst"].tolist()
        weights = agg["n_hits"].tolist()

        missing = (set(srcs) | set(dsts)) - set(G.nodes())
        if missing:
            G.add_nodes_from((n, {"phylum": "unknown", "genus": "unknown", "species": "unknown"}) for n in missing)

        G.add_edges_from((s, d, {"weight": int(w)}) for s, d, w in zip(srcs, dsts, weights))

    isolated = [n for n in G.nodes() if G.degree(n) == 0]
    if isolated:
        G.remove_nodes_from(isolated)

    return G


def compute_partition_stats(G: nx.DiGraph, attr: str = "species") -> dict:
    """How much of the network's connectivity is internal versus external, weighted by edge weight. Assortativity is computed separately for species, genus, and phylum. Called on the real (query-filtered but not downsampled) graph."""
    stats = {"n_nodes": G.number_of_nodes(), "n_edges": G.number_of_edges()}
    if G.number_of_edges() == 0:
        stats["error"] = "No edges in the current graph — nothing to compute homophily stats on."
        return stats

    partition = nx.get_node_attributes(G, attr)
    internal, external = 0, 0
    for u, v, data in G.edges(data=True):
        weight = data.get("weight", 1)
        if partition.get(u) == partition.get(v):
            internal += weight
        else:
            external += weight
    stats["internal_weight"] = internal
    stats["external_weight"] = external
    stats["internal_external_weight_ratio"] = (internal / external) if external else None

    for label, a in (("species_assortativity", "species"), ("genus_assortativity", "genus"), ("phylum_assortativity", "phylum")):
        try:
            stats[label] = _weighted_attribute_assortativity(G, a)
        except Exception:
            stats[label] = None

    return stats


def compute_display_context(session, taxon_df, contigmap_df, graph_df, plasmid_only: bool = False) -> dict:
    """Filters the main dataset down to genomes referenced by the session's last query (if any), then build two graphs from that filtered set:
    - stats_G: from the full query-filtered data, before any downsampling.
    - G: from the (possibly downsampled) display_taxon/display_graph.

    graph_df is the raw graph_table read at contig level and it's resolved to genome level here, before any of the genome-level logic below runs.

    With plasmid_only=True, only spacer hits landing on a plasmid contig are kept (see filter_plasmid_hits), and only the genomes still linked by at least one such hit are considered at all.
    """
    graph_df = attach_fnames_to_graph(graph_df, contigmap_df)
    if plasmid_only:
        graph_df = filter_plasmid_hits(graph_df, contigmap_df)

    selected_fnames, filter_source = resolve_selected_fnames(session, taxon_df, contigmap_df) # filter_source is the reason why we filter

    if selected_fnames:
        real_taxon, real_graph = filter_for_selection(taxon_df, graph_df, selected_fnames)
    else:
        real_taxon, real_graph = taxon_df, graph_df

    if plasmid_only:
        # Most genomes have no plasmid hit at all. Drop them now, before _cap_by_connectivity downsamples, so we only downsample nodes with edges
        linked = set(real_graph["fname_src"]) | set(real_graph["fname_dst"])
        real_taxon = real_taxon[real_taxon["fname"].isin(linked)]

    stats_G = build_digraph(real_taxon, real_graph)

    display_taxon, display_graph, warning = _cap_by_connectivity(real_taxon, real_graph)
    G = stats_G if warning is None else build_digraph(display_taxon, display_graph)

    return {
        "taxon_df": taxon_df,
        "graph_df": graph_df,
        "display_taxon": display_taxon,
        "display_graph": display_graph,
        "G": G,
        "stats_G": stats_G,
        "selected_fnames": selected_fnames,
        "filter_source": filter_source,
        "warning": warning,
        "plasmid_only": plasmid_only,
    }

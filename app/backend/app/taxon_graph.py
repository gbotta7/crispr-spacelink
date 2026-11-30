import networkx as nx
import pandas as pd
from sqlalchemy import text

from .config import VISIBLE_HITS
from .db import db_connection

LEVELS = ("phylum", "genus", "species")

# An edge needs at least this many shared spacers to be drawn
TAXON_GRAPH_MIN_SHARED_SPACERS = 10


def directed_spacer_counts(session, level: str) -> pd.DataFrame:
    """One row per ordered pair of different taxa (src -> dst): src, dst, n_spacers_hit (the distinct spacers of src that hit dst) and n_hits (all the hits, a spacer can hit more than once)."""
    if level not in LEVELS:  # the level is spliced into the SQL, so it must be one of the two known columns
        raise ValueError(f"level must be one of {LEVELS}")

    sql = text(
        f"""
        SELECT ts.{level} AS src, td.{level} AS dst,
               COUNT(DISTINCT p.spacer_id) AS n_spacers_hit,
               COUNT(*) AS n_hits
        FROM {VISIBLE_HITS} p
        JOIN contigmap_table cs ON cs.contig_id = p.contig_id_src
        JOIN contigmap_table cd ON cd.contig_id = p.contig_id_dst
        JOIN taxon_table ts ON ts.fname = cs.fname
        JOIN taxon_table td ON td.fname = cd.fname
        WHERE ts.{level} <> td.{level}
        GROUP BY src, dst
        """
    )
    with session.lock, db_connection() as conn:
        return pd.read_sql(sql, conn)


def taxon_spacer_stats(session, level: str) -> dict:
    """For every taxon: {taxon: (n_spacers, n_spacers_shared)}.

    n_spacers is how many distinct spacers the taxon has in total (from
    spacerinfo_table); n_spacers_shared is how many of those hit a genome of a
    different taxon at least once (multiple taxa count as 1)."""
    if level not in LEVELS:
        raise ValueError(f"level must be one of {LEVELS}")

    totals_sql = text(
        f"""
        SELECT t.{level} AS taxon, COUNT(DISTINCT si.spacer_id) AS n_spacers
        FROM spacerinfo_table si
        JOIN contigmap_table c ON c.contig_id = si.contig_id
        JOIN taxon_table t ON t.fname = c.fname
        GROUP BY taxon
        """
    )
    shared_sql = text(
        f"""
        SELECT ts.{level} AS taxon, COUNT(DISTINCT p.spacer_id) AS n_spacers_shared
        FROM {VISIBLE_HITS} p
        JOIN contigmap_table cs ON cs.contig_id = p.contig_id_src
        JOIN contigmap_table cd ON cd.contig_id = p.contig_id_dst
        JOIN taxon_table ts ON ts.fname = cs.fname
        JOIN taxon_table td ON td.fname = cd.fname
        WHERE ts.{level} <> td.{level}
        GROUP BY taxon
        """
    )
    with session.lock, db_connection() as conn:
        totals = pd.read_sql(totals_sql, conn)
        shared = pd.read_sql(shared_sql, conn)
    merged = totals.merge(shared, on="taxon", how="outer").fillna(0)
    return {r.taxon: (int(r.n_spacers), int(r.n_spacers_shared)) for r in merged.itertuples()}


def build_graph(df: pd.DataFrame) -> nx.Graph:
    """The undirected graph: one edge per pair of taxa, weight = the shared spacers (both directions added up)."""
    spacers = {(r.src, r.dst): int(r.n_spacers_hit) for r in df.itertuples()}
    n_hits = {(r.src, r.dst): int(r.n_hits) for r in df.itertuples()}
    G = nx.Graph()
    for a, b in sorted({tuple(sorted(k)) for k in spacers}):
        G.add_edge(
            a,
            b,
            weight=spacers.get((a, b), 0) + spacers.get((b, a), 0),
            n_hits=n_hits.get((a, b), 0) + n_hits.get((b, a), 0),
        )
    return G


def level_payload(G: nx.Graph, n_genomes: dict, spacer_stats: dict | None = None, min_shared: int = TAXON_GRAPH_MIN_SHARED_SPACERS) -> dict:
    """The drawable form of one level: nodes with a fixed position (the layout is computed here, so the graph never moves), edges, and the weight range."""
    H = G.copy()
    H.remove_edges_from([(u, v) for u, v, w in H.edges(data="weight") if w < min_shared])
    H.remove_nodes_from(list(nx.isolates(H)))

    # Taxa with no edge at all are not part of the layout
    isolated = [
        {
            "id": t,
            "n_genomes": int(n_genomes.get(t, 0)),
            "n_spacers": int((spacer_stats or {}).get(t, (0, 0))[0]),
            "n_spacers_shared": int((spacer_stats or {}).get(t, (0, 0))[1]),
        }
        for t in sorted(n_genomes)
        if t not in H and t and t != "unknown"
    ]
    if len(H) == 0:
        return {"nodes": [], "edges": [], "isolated": isolated, "max_weight": 0, "n_edges_hidden": G.number_of_edges()}

    # The layout pulls two taxa together in proportion to their shared spacers, so use fractions to keep it the same for every dataset
    max_weight = max(w for *_, w in H.edges(data="weight"))
    for _, _, d in H.edges(data=True):
        d["pull"] = d["weight"] / max_weight

    pos = nx.spring_layout(H, weight="pull", seed=42, k=1.5 / max(len(H), 1) ** 0.5, iterations=300) # for k look at https://www.reingold.co/force-directed.pdf
    strength = dict(H.degree(weight="weight"))
    nodes = [
        {
            "id": n,
            "x": round(float(pos[n][0]), 5),
            "y": round(float(pos[n][1]), 5),
            "strength": int(strength[n]),  # the taxon's total of shared spacers over all its edges: sets the node's size
            "n_genomes": int(n_genomes.get(n, 0)),
            # what the label shows: of its own distinct spacers, how many hit another taxon
            "n_spacers": int((spacer_stats or {}).get(n, (0, 0))[0]),
            "n_spacers_shared": int((spacer_stats or {}).get(n, (0, 0))[1]),
        }
        for n in sorted(H.nodes)
    ]
    edges = [
        {"source": u, "target": v, "weight": int(d["weight"]), "n_hits": int(d["n_hits"])}
        for u, v, d in H.edges(data=True)
    ]
    return {
        "nodes": nodes,
        "edges": edges,
        "isolated": isolated,
        "max_weight": int(max_weight),
        "n_edges_hidden": G.number_of_edges() - H.number_of_edges(),
    }


def build_color_order(network_nodes: list, taxon_df: pd.DataFrame) -> dict:
    """The order in which genera (and species) are handed colours, shared by the network and this graph so a taxon has the same colour in both."""
    order = {}
    for key in LEVELS:
        in_network = sorted({n.get(key) for n in network_nodes if n.get(key) and n.get(key) != "unknown"})
        everything = {v for v in taxon_df[key].dropna().unique() if v and v != "unknown"}
        order[key] = in_network + sorted(everything - set(in_network))
    return order


def build_taxon_graph_payload(session, taxon_df: pd.DataFrame, network_nodes: list) -> dict:
    """Both levels, ready to serve (see routers/charts.py)."""
    levels = {}
    for level in LEVELS:
        n_genomes = taxon_df.groupby(level)["fname"].nunique().to_dict()
        levels[level] = level_payload(build_graph(directed_spacer_counts(session, level)), n_genomes, taxon_spacer_stats(session, level))
    return {
        "levels": levels,
        "min_shared_spacers": TAXON_GRAPH_MIN_SHARED_SPACERS,
        "color_order": build_color_order(network_nodes, taxon_df),
    }

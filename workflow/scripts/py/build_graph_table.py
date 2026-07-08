import sqlite3
from pathlib import Path
import networkx as nx
from typing import Optional


def parse_ap_tag(ap_string: str) -> list[tuple[str, str, int]]:
    """
    Extract (accession, strand, pos) triples from
    ap:Z:acc,strand,pos;acc,strand,pos;...
    """
    hits = []
    for entry in ap_string.split(';'):
        if not entry:
            continue
        parts = entry.split(",")
        if len(parts) >= 3:
            acc, strand, pos = parts[0], parts[1], int(parts[2])
            hits.append((acc, strand, pos))
    return hits


def get_fname(chrom_name: str, cur: sqlite3.Cursor, cache: dict) -> Optional[str]:
    if chrom_name in cache:
        return cache[chrom_name]
    cur.execute("SELECT fname FROM chrom_map_table WHERE chrom_name = ?", (chrom_name,))
    row = cur.fetchone()
    fname = row[0] if row else None
    cache[chrom_name] = fname
    return fname


def get_spacer_id(spacer_sequence: str, fname_src: str, cur: sqlite3.Cursor, cache: dict) -> Optional[int]:
    key = (spacer_sequence, fname_src)
    if key in cache:
        return cache[key]
    cur.execute("SELECT spacer_id FROM spacer_table WHERE spacer_sequence = ? AND fname_src = ?", (spacer_sequence, fname_src))
    row = cur.fetchone()
    spacer_id = row[0] if row else None
    cache[key] = spacer_id
    return spacer_id


def process_paf(
    paf_path: Path,
    source_genome: str,
    chrom_cur: sqlite3.Cursor,
    spacer_cur: sqlite3.Cursor,
    chrom_cache: dict,
    spacer_cache: dict,
) -> list[tuple[str, str, int, int, int, str]]:
    """
    Returns a list of hit rows:
        (fname_out, fname_in, spacer_id, start_hit, end_hit, strand_hit)
    one per accession match (primary + ap:Z alternates) per PAF line.
    """
    hits: list[tuple[str, str, int, int, int, str]] = []

    with open(paf_path) as f:
        for line in f:
            fields = line.rstrip("\n").split("\t")
            if len(fields) < 12:
                continue

            spacer_sequence = fields[0]
            primary_chrom = fields[5]
            primary_strand = fields[4]
            primary_start = int(fields[7])
            primary_end = int(fields[8])
            block_len = primary_end - primary_start

            spacer_id = get_spacer_id(spacer_sequence, source_genome, spacer_cur, spacer_cache)
            if spacer_id is None:
                continue

            # primary hit: real coordinates from PAF target fields
            candidates = [(primary_chrom, primary_strand, primary_start, primary_end)]

            for field in fields[12:]:
                if field.startswith("ap:Z:"):
                    for acc, strand, pos in parse_ap_tag(field[5:]):
                        candidates.append((acc, strand, pos, pos + block_len))
                    break

            for acc, strand, start_hit, end_hit in candidates:
                fname_in = get_fname(acc, chrom_cur, chrom_cache)
                if fname_in is None:
                    continue
                hits.append((source_genome, fname_in, spacer_id, start_hit, end_hit, strand))

    return hits


def build_genome_graph(
    paf_files: list[str],
    chrommap_db_path: str,
    spacers_db_path: str,
) -> nx.DiGraph:
    """
    Build a directed genome graph: edge (fname_src -> fname_dst) carries a list
    of hits, each (hit_id, spacer_id, start_hit, end_hit, strand_hit).
    """
    G = nx.DiGraph()

    chrom_conn = sqlite3.connect(chrommap_db_path)
    chrom_cur = chrom_conn.cursor()
    spacer_conn = sqlite3.connect(spacers_db_path)
    spacer_cur = spacer_conn.cursor()

    chrom_cache: dict[str, str | None] = {}
    spacer_cache: dict[str, int | None] = {}

    try:
        for paf_file in paf_files:
            paf_path = Path(paf_file)
            source_genome = paf_path.stem.split("_spacers")[0]
            hits = process_paf(
                paf_path, source_genome, chrom_cur, spacer_cur, chrom_cache, spacer_cache
            )
            for fname_out, fname_in, spacer_id, start_hit, end_hit, strand_hit in hits:
                if not fname_in or fname_in == fname_out:
                    continue
                if G.has_edge(fname_out, fname_in):
                    G[fname_out][fname_in]["hits"].append(
                        (spacer_id, start_hit, end_hit, strand_hit)
                    )
                else:
                    G.add_edge(
                        fname_out, fname_in,
                        hits=[(spacer_id, start_hit, end_hit, strand_hit)],
                    )

        for _, _, data in G.edges(data=True):
            data["weight"] = len(data["hits"])
    finally:
        chrom_conn.close()
        spacer_conn.close()

    return G


def graph_to_entries(
    G: nx.DiGraph,
) -> list[tuple[str, str, int, int, int, str]]:
    """
    Flatten the graph into rows matching panbacgraph_table:
        (fname_out, fname_in, spacer_id, start_hit, end_hit, strand_hit)
    """
    entries: list[tuple[str, str, int, int, int, str]] = []
    for fname_out, fname_in, data in G.edges(data=True):
        for spacer_id, start_hit, end_hit, strand_hit in data.get("hits", []):
            entries.append((fname_out, fname_in, spacer_id, start_hit, end_hit, strand_hit))
    return entries


# def entries_to_graph(
#     entries: list[tuple[str, str, int, int, int, str]],
# ) -> nx.DiGraph:
#     """
#     Rebuild the directed genome graph from panbacgraph_table-style rows.
#     """
#     G = nx.DiGraph()
#     for fname_out, fname_in, spacer_id, start_hit, end_hit, strand_hit in entries:
#         if G.has_edge(fname_out, fname_in):
#             G[fname_out][fname_in]["hits"].append(
#                 (spacer_id, start_hit, end_hit, strand_hit)
#             )
#         else:
#             G.add_edge(
#                 fname_out, fname_in,
#                 hits=[(spacer_id, start_hit, end_hit, strand_hit)],
#             )

#     for _, _, data in G.edges(data=True):
#         data["weight"] = len(data["hits"])

#     return G


def write_entries_to_db(
    entries: list[tuple[str, str, int, int, int, str]], db_path: str
) -> None:
    """
    Persist hit rows into panbacgraph_table (sqlite version — swap to
    psycopg2/SERIAL if this actually lives in Postgres).
    """
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    cur.execute("""
        CREATE TABLE IF NOT EXISTS panbacgraph_table (
            hit_id     INTEGER PRIMARY KEY AUTOINCREMENT,
            fname_src  TEXT NOT NULL,
            fname_dst   TEXT NOT NULL,
            spacer_id  INTEGER NOT NULL REFERENCES spacer_table(spacer_id),
            start_hit  INTEGER NOT NULL,
            end_hit    INTEGER NOT NULL,
            strand_hit TEXT CHECK (strand_hit IN ('+', '-')),
            UNIQUE (fname_src, fname_dst, spacer_id, start_hit, end_hit)
        )
    """)
    
    cur.executemany(
        """
        INSERT OR IGNORE INTO panbacgraph_table
            (fname_src, fname_dst, spacer_id, start_hit, end_hit, strand_hit)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        entries,
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_pbg_fname_src ON panbacgraph_table (fname_src)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_pbg_fname_dst ON panbacgraph_table (fname_dst)")
    conn.commit()
    conn.close()


def read_entries_from_db(db_path: str) -> list[tuple[str, str, int, int, int, str]]:
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute(
        "SELECT fname_src, fname_dst, spacer_id, start_hit, end_hit, strand_hit "
        "FROM panbacgraph_table"
    )
    entries = cur.fetchall()
    conn.close()
    return entries


paf_files = snakemake.input["interactions"]
chrommap_db_path = snakemake.input["chrommap_db"]
spacers_db_path = snakemake.input["spacers_db"]
graph_db_path = snakemake.output["graph_db"]

G = build_genome_graph(
    paf_files,
    chrommap_db_path,
    spacers_db_path
)
entries = graph_to_entries(G)
write_entries_to_db(entries, graph_db_path)
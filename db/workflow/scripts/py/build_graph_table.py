import csv
from pathlib import Path
from typing import Optional
import gzip
import numpy as np
import pandas as pd
import sys
import networkx as nx

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

BASE_BIN_SIZE = 10000

def load_contig_length(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_length"]))

def load_contig_id(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_id"]))

def load_spacer_map(spacers_csv_path: str) -> dict[str, int]:
    """
    Load spacer CSV into a {spacer_sequence: spacer_id} dict
    """
    df = pd.read_csv(spacers_csv_path)
    return dict(zip(df["spacer_seq"], df["spacer_id"]))

def load_gff_map(gff_csv_path: str) -> dict:
    df = pd.read_csv(
        gff_csv_path,
        usecols=["contig_id", "bin_id", "start_pos", "end_pos"],
        dtype={"contig_id": "int32", "bin_id": "int32", "start_pos": "int32", "end_pos": "int32"},
    ).sort_values(["contig_id", "start_pos"])

    index = {}
    for cid, g in df.groupby("contig_id", sort=False):
        index[cid] = (
            g["start_pos"].to_numpy(),
            g["end_pos"].to_numpy(),
            g["bin_id"].to_numpy(),
        )
    return index

def best_bin_id(index: dict, contig_id, start: int, end: int) -> Optional[int]:
    """
    bin_id of the feature with the largest overlap with the 1-based inclusive
    [start, end] on contig_id. None if no feature overlaps.
    """
    entries = index.get(contig_id)
    if entries is None:
        return None
    starts, ends, bin_ids = entries

    n = int(np.searchsorted(starts, end, side="right"))  # features starting <= end
    if n == 0:
        return None

    overlap = np.minimum(ends[:n], end) - np.maximum(starts[:n], start) + 1
    j = int(np.argmax(overlap))
    if overlap[j] <= 0:
        return None
    return int(bin_ids[j])

# def compute_max_level(seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
#     """
#     Find the smallest level L such that base_bin * 2^L >= seq_length that covers the entire sequence in a single bin.
#     """
#     max_level = 0
#     while base_bin * (2 ** max_level) < seq_length:
#         max_level += 1
#     return max_level

# def get_bin_id(start: int, end: int, seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
#     """
#     Assign a hierarchical bin_id to a (start, end) feature (1-based, inclusive),
#     given the length of the sequence it lives on.
#     """
#     s = start - 1
#     e = end

#     max_level = compute_max_level(seq_length, base_bin)

#     for level in range(max_level, -1, -1):
#         bin_size = base_bin * (2 ** (max_level - level))
#         start_bin = s // bin_size
#         end_bin = (e - 1) // bin_size
#         if start_bin == end_bin:
#             offset = (2 ** level) - 1
#             return offset + start_bin

#     return 0  # unreachable safety fallback (root always matches)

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


def get_contig_id(contig_name: str, contig_map: dict[str, str]) -> Optional[str]:
    return contig_map.get(contig_name)

def get_contig_length(contig_name: str, contig_map: dict[str, str]) -> Optional[str]:
    return contig_map.get(contig_name)

def get_spacer_id(spacer_sequence: str, spacer_map: dict[str, int]) -> Optional[int]:
    return spacer_map.get(spacer_sequence)


def process_paf(
    paf_path: Path,
    contig_map: dict[str, str],
    contig_length: dict[str, int],
    spacer_map: dict[str, int],
    gff_map: dict[int, tuple]
) -> list[tuple[str, str, int, int, int, str, int]]:

    hits: list[tuple[str, str, int, int, int, str, int]] = []

    with open(paf_path) as f:
        for line in f:
            fields = line.rstrip("\n").split("\t")
            if len(fields) < 12:
                continue

            query_name = fields[0]
            source_contig, spacer_sequence = query_name.split(":", 1)
            primary_contig = fields[5]
            primary_strand = fields[4]
            primary_start = int(fields[7])
            primary_end = int(fields[8])
            block_len = primary_end - primary_start
            spacer_len = len(spacer_sequence)

            # Exact matches only: the whole spacer is aligned, every aligned base
            # matches (col 10), and there are no gaps (col 11 == spacer length)
            query_start = int(fields[2])
            query_end = int(fields[3])
            n_matches = int(fields[9])
            aln_block_len = int(fields[10])
            if not (
                query_start == 0
                and query_end == spacer_len
                and n_matches == spacer_len
                and aln_block_len == spacer_len
            ):
                continue

            spacer_id = get_spacer_id(spacer_sequence, spacer_map)
            if spacer_id is None:
                continue

            # primary hit: real coordinates from PAF target fields
            candidates = [(primary_contig, primary_strand, primary_start, primary_end)]

            for field in fields[12:]:
                if field.startswith("ap:Z:"):
                    for contig_name_dst, strand, pos in parse_ap_tag(field[5:]):
                        candidates.append((contig_name_dst, strand, pos, pos + block_len))
                    break

            for contig_name_dst, strand, start_hit, end_hit in candidates:
                contig_id_src = get_contig_id(source_contig, contig_map)
                contig_id_dst = get_contig_id(contig_name_dst, contig_map)
                auto = 0
                if contig_id_src == contig_id_dst:
                    auto = 1
                seq_length = get_contig_length(contig_name_dst, contig_length)
                # bin_id = get_bin_id(start_hit + 1, end_hit, seq_length) # PAF is 0-based
                bin_id = best_bin_id(gff_map, contig_id_dst, start_hit + 1, end_hit)
                hits.append((contig_id_src, contig_id_dst, spacer_id, start_hit, end_hit, bin_id, strand, auto))

    return hits


def build_genome_graph(
    paf_file: str,
    contigmap_csv_path: str,
    spacers_csv_path: str,
    gff_csv_path: str
) -> nx.DiGraph:

    G = nx.DiGraph()

    contig_length = load_contig_length(contigmap_csv_path)
    contig_map = load_contig_id(contigmap_csv_path)
    spacer_map = load_spacer_map(spacers_csv_path)
    gff_map = load_gff_map(gff_csv_path)

    paf_path = Path(paf_file)
    hits = process_paf(paf_path, contig_map, contig_length, spacer_map, gff_map)
    for contig_id_src, contig_id_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit, auto in hits:
        if G.has_edge(contig_id_src, contig_id_dst):
            G[contig_id_src][contig_id_dst]["hits"].append(
                (spacer_id, start_hit, end_hit, bin_id, strand_hit, auto)
            )
        else:
            G.add_edge(
                contig_id_src, contig_id_dst,
                hits=[(spacer_id, start_hit, end_hit, bin_id, strand_hit, auto)],
            )

    for _, _, data in G.edges(data=True):
        data["weight"] = len(data["hits"])

    return G


def graph_to_entries(
    G: nx.DiGraph,
) -> list[tuple[int, int, int, int, int, int, str, int]]:

    entries: list[tuple[int, int, int, int, int, int, str, int]] = []
    for contig_id_src, contig_id_dst, data in G.edges(data=True):
        for spacer_id, start_hit, end_hit, bin_id, strand_hit, auto in data.get("hits", []):
            entries.append((contig_id_src, contig_id_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit, auto))
    return entries


def write_entries_to_csv(
    entries: list[tuple[int, int, int, int, int, int, str, int]], csv_path: str
) -> None:
    fieldnames = ["contig_id_src", "contig_id_dst", "spacer_id", "start_hit", "end_hit", "bin_id", "strand_hit", "auto"]

    deduped = list(dict.fromkeys(entries))  # preserves order, drops exact dupes

    with open(csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(fieldnames)
        writer.writerows(deduped)

paf_file = snakemake.input["all_interactions"]
contigmap_csv_path = snakemake.input["contigmap_csv"]
spacers_csv_path = snakemake.input["spacerseq_csv"]
gff_csv_path = snakemake.input["gff_csv"]
graph_csv_path = snakemake.output["graph_csv"]

G = build_genome_graph(
    paf_file,
    contigmap_csv_path,
    spacers_csv_path,
    gff_csv_path
)
entries = graph_to_entries(G)
write_entries_to_csv(entries, graph_csv_path)
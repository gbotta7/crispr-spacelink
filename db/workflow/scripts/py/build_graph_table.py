import csv
from pathlib import Path
from typing import Optional
import gzip
import pandas as pd
import sys
import networkx as nx
import traceback

KEEP_TYPES = {"gene", "pseudogene", "mobile_genetic_element", "ncRNA", "rRNA", "tRNA", "origin_of_replication"}
BASE_BIN_SIZE = 1000

def compute_max_level(seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
    """
    Find the smallest level L such that base_bin * 2^L >= seq_length that covers the entire sequence in a single bin.
    """
    max_level = 0
    while base_bin * (2 ** max_level) < seq_length:
        max_level += 1
    return max_level

def get_bin_id(start: int, end: int, seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
    """
    Assign a hierarchical bin_id to a (start, end) feature (1-based, inclusive),
    given the length of the sequence it lives on.
    """
    s = start - 1
    e = end

    max_level = compute_max_level(seq_length, base_bin)

    for level in range(max_level, -1, -1):
        bin_size = base_bin * (2 ** (max_level - level))
        start_bin = s // bin_size
        end_bin = (e - 1) // bin_size
        if start_bin == end_bin:
            offset = (2 ** level) - 1
            return offset + start_bin

    return 0  # unreachable safety fallback (root always matches)

def parse_attrs(attrs: str) -> dict:
    """Parse a GFF3 attributes column into a dict of key -> value."""
    parsed = {}
    for tag_val in attrs.split(";"):
        if "=" in tag_val:
            key, _, val = tag_val.partition("=")
            parsed[key] = val
    return parsed

def parse_gff3(path: Path) -> tuple[list[dict], dict[str, int]]:
    """Yield records from a GFF3 file as dicts."""
    opener = gzip.open(path, "rt") if path.suffix == ".gz" else open(path)
    records = []
    seq_lengths = {} # to build a binning tree with the right depth
    i = 0
    with opener as fh:
        product = None
        for line in fh:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            cols = line.split("\t")
            if len(cols) < 9:
                continue
            seqid, source, ftype, start, end, score, strand, phase, attrs = cols
            attr_dict = parse_attrs(attrs)

            product = attr_dict.get("product") or attr_dict.get("Note")
            start_i, end_i = int(start), int(end)

            if (
                ftype == "CDS"
                and i > 0
                and seqid == records[i - 1]["seqid"]
                and start_i >= records[i - 1]["start"]
                and end_i <= records[i - 1]["end"]
                and strand == records[i - 1]["strand"]
            ):
                records[i - 1]["product"] = product
                is_phage_hit = product is not None and (
                    "phage" in product.lower() or "capsid" in product.lower()
                )
                if is_phage_hit:
                    records[i - 1]["is_phage"] = 1
            
            if ftype not in KEEP_TYPES:
                continue

            
            seq_lengths[seqid] = max(seq_lengths.get(seqid, 0), end_i)

            i += 1 # Save the index of the last appended record
            records.append({
                "seqid": seqid,
                "type": ftype,
                "start": start_i,
                "end": end_i,
                "strand": strand,
                "gene": attr_dict.get("gene"),
                "product": product,
                "is_phage": int(product is not None and ("phage" in product.lower() or "capsid" in product.lower())),
                "file": str(path.parent.name),
            })
    return records, seq_lengths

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


def get_fname(chrom_name: str, chrom_map: dict[str, str]) -> Optional[str]:
    return chrom_map.get(chrom_name)


def get_spacer_id(spacer_sequence: str, spacer_map: dict[str, int]) -> Optional[int]:
    return spacer_map.get(spacer_sequence)


def process_paf(
    paf_path: Path,
    source_genome: str,
    chrom_map: dict[str, str],
    spacer_map: dict[str, int],
    gff_dir: str,
) -> list[tuple[str, str, int, int, int, str]]:
    """
    Returns a list of hit rows:
        (fname_src, fname_dst, spacer_id, start_hit, end_hit, strand_hit)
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

            spacer_id = get_spacer_id(spacer_sequence, spacer_map)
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
                fname_dst = get_fname(acc, chrom_map)
                if fname_dst is None:
                    continue
                _, seq_lengths = parse_gff3(Path(f"{gff_dir}/{fname_dst}/genomic.gff.gz"))
                bin_id = get_bin_id(start_hit, end_hit, seq_lengths.get(acc, 0))
                hits.append((source_genome, fname_dst, spacer_id, start_hit, end_hit, bin_id, strand))

    return hits


def load_chrom_map(chrommap_csv_path: str) -> dict[str, str]:
    """
    Load chrommap CSV into a {contig_name: fname} dict
    """
    df = pd.read_csv(chrommap_csv_path)
    return dict(zip(df["contig_name"], df["fname"]))


def load_spacer_map(spacers_csv_path: str) -> dict[str, int]:
    """
    Load spacer CSV into a {spacer_sequence: spacer_id} dict
    """
    df = pd.read_csv(spacers_csv_path)
    return dict(zip(df["spacer_seq"], df["spacer_id"]))


def build_genome_graph(
    paf_files: list[str],
    chrommap_csv_path: str,
    spacers_csv_path: str,
    gff_dir: str,
) -> nx.DiGraph:
    """
    Build a directed genome graph: edge (fname_src -> fname_dst) carries a list
    of hits, each (hit_id, spacer_id, start_hit, end_hit, strand_hit).
    """
    G = nx.DiGraph()

    chrom_map = load_chrom_map(chrommap_csv_path)
    spacer_map = load_spacer_map(spacers_csv_path)

    for paf_file in paf_files:
        paf_path = Path(paf_file)
        source_genome = paf_path.stem.split("_spacers")[0]
        hits = process_paf(paf_path, source_genome, chrom_map, spacer_map, gff_dir)
        for fname_src, fname_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit in hits:
            if not fname_dst or fname_dst == fname_src:
                continue
            if G.has_edge(fname_src, fname_dst):
                G[fname_src][fname_dst]["hits"].append(
                    (spacer_id, start_hit, end_hit, bin_id, strand_hit)
                )
            else:
                G.add_edge(
                    fname_src, fname_dst,
                    hits=[(spacer_id, start_hit, end_hit, bin_id, strand_hit)],
                )

    for _, _, data in G.edges(data=True):
        data["weight"] = len(data["hits"])

    return G


def graph_to_entries(
    G: nx.DiGraph,
) -> list[tuple[str, str, int, int, int, str]]:
    """
    Flatten the graph into rows matching panbacgraph_table:
        (fname_src, fname_dst, spacer_id, start_hit, end_hit, strand_hit)
    """
    entries: list[tuple[str, str, int, int, int, str]] = []
    for fname_src, fname_dst, data in G.edges(data=True):
        for spacer_id, start_hit, end_hit, bin_id, strand_hit in data.get("hits", []):
            entries.append((fname_src, fname_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit))
    return entries


def write_entries_to_csv(
    entries: list[tuple[str, str, int, int, int, str]], csv_path: str
) -> None:
    fieldnames = ["fname_src", "fname_dst", "spacer_id", "start_hit", "end_hit", "bin_id", "strand_hit"]

    deduped = list(dict.fromkeys(entries))  # preserves order, drops exact dupes

    with open(csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(fieldnames)
        writer.writerows(deduped)


def read_entries_from_csv(csv_path: str) -> list[tuple[str, str, int, int, int, str]]:
    df = pd.read_csv(csv_path)
    return list(
        df[["fname_src", "fname_dst", "spacer_id", "start_hit", "end_hit", "bin_id", "strand_hit"]]
        .itertuples(index=False, name=None)
    )


paf_files = snakemake.input["interactions"]
chrommap_csv_path = snakemake.input["chrommap_csv"]
spacers_csv_path = snakemake.input["spacers_csv"]
graph_csv_path = snakemake.output["graph_csv"]
gff_dir = snakemake.params["gff_dir"]
log = snakemake.log[0]

with open(log, "w") as log_f:
    sys.stderr = log_f
    
    try:
        G = build_genome_graph(
            paf_files,
            chrommap_csv_path,
            spacers_csv_path,
            gff_dir
        )
        entries = graph_to_entries(G)
        write_entries_to_csv(entries, graph_csv_path)
    except Exception:
        traceback.print_exc(file=log_f)
        log_f.flush()
        raise
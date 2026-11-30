import csv
import glob
import os
import sys
import numpy as np
from pathlib import Path
from typing import Optional
import pandas as pd

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

BASE_BIN_SIZE = 10000

def load_contig_length(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_length"]))

def load_contig_id(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_id"]))

# def compute_max_level(seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
#     """Smallest level L such that base_bin * 2^L >= seq_length."""
#     max_level = 0
#     while base_bin * (2 ** max_level) < seq_length:
#         max_level += 1
#     return max_level
    
# def get_bin_id(start: int, end: int, seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
#     """Hierarchical (UCSC-style) bin id for a 1-based inclusive [start, end] feature."""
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
#     return 0  # unreachable: root always matches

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

def get_sample_name(spacer_path: Path) -> str:
    """Derive a genome accession from the filename,
    e.g. 'GCF_000005845_spacers.fa' -> 'GCF_000005845.2'
    """
    name = spacer_path.name
    if name.endswith("_spacers.fa"):
        name = name[: -len("_spacers.fa")]
    return name

def parse_spacer_file(path: Path):
    """
    Yield spacer sequences from a FASTA file, skipping header lines.
    """
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith(">"):
                continue
            yield line

def build_spacer_table(spacer_files, contigmap_csv_path: str, gff_csv_path: str, spacerseq_csv_path: str, spacerinfo_csv_path: str, repseq_csv_path: str) -> None:
    
    contigmap = load_contig_id(contigmap_csv_path)
    length_dict = load_contig_length(contigmap_csv_path)
    gff_map = load_gff_map(gff_csv_path)

    rows_info = []
    dict_spacers = {}
    dict_reps = {}
    spacer_id = 0
    rep_id = 0
    u_spacers = set()
    u_reps = set()
    for spacer_file in spacer_files:
        spacer_path = Path(spacer_file)
        source_fname = get_sample_name(spacer_path)

        arrays = pd.read_csv(
            f"{spacer_path.parent}/{source_fname}_arrays.bed",
            sep="\t",
            header=None,
            names=["contig_name", "start", "end", "count", "rep_seq"])

        spacer_ct = 0
        array_id = 0
        offset = 0
        for spacer_seq in parse_spacer_file(spacer_path):
            # spacer_info table
            if spacer_ct == arrays["count"].iloc[array_id]: # change array
                array_id += 1
                spacer_ct = 0
                offset = 0
            spacer_ct += 1

            # spacer_seq and rep_seq tables
            rep_seq = arrays["rep_seq"].iloc[array_id]
            contig_name = arrays["contig_name"].iloc[array_id]
            if spacer_seq not in u_spacers:
                u_spacers.add(spacer_seq)
                dict_spacers[spacer_seq] = spacer_id
                spacer_id += 1
            if rep_seq not in u_reps:
                u_reps.add(rep_seq)
                dict_reps[rep_seq] = rep_id
                rep_id += 1

            offset += len(arrays["rep_seq"].iloc[array_id])
            start_spacer = arrays["start"].iloc[array_id] + offset
            end_spacer = start_spacer + len(spacer_seq)

            if contig_name not in contigmap or contig_name not in length_dict:
                print(f"WARNING: contig {contig_name} not found in contigmap; skipping spacer/array", file=sys.stderr)
                continue
            
            contig_id = contigmap[contig_name]
            rows_info.append([contig_id,
                              array_id, dict_spacers[spacer_seq],
                              start_spacer,
                              end_spacer,
                              #  get_bin_id(start_spacer, end_spacer, length_dict[contig_name]),
                              best_bin_id(gff_map, contig_id, start_spacer, end_spacer),
                              dict_reps[rep_seq]])
            offset += len(spacer_seq)

    with open(spacerinfo_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["contig_id", "array_id", "spacer_id", "start_spacer", "end_spacer", "bin_id", "rep_id"])
        writer.writerows(rows_info)

    with open(spacerseq_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["spacer_id", "spacer_seq"])
        for spacer_seq, spacer_id in dict_spacers.items():
            writer.writerow([spacer_id, spacer_seq])
    
    with open(repseq_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["rep_id", "rep_seq"])
        for rep_seq, rep_id in dict_reps.items():
            writer.writerow([rep_id, rep_seq])

spacer_files = glob.glob(os.path.join(snakemake.input["minced_proc"], "*_spacers.fa"))
contigmap_csv_path = snakemake.input["contigmap_csv"]
gff_csv_path = snakemake.input["gff_csv"]
spacerseq_csv_path = snakemake.output["spacerseq_csv"]
spacerinfo_csv_path = snakemake.output["spacerinfo_csv"]
repseq_csv_path = snakemake.output["repseq_csv"]

build_spacer_table(spacer_files, contigmap_csv_path, gff_csv_path, spacerseq_csv_path, spacerinfo_csv_path, repseq_csv_path)
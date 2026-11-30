import csv
import glob
import os
import re
import sys
import numpy as np
from pathlib import Path
from typing import Optional
import pandas as pd

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

BASE_BIN_SIZE = 10000

# An array is "cas-associated" if a cas gene lies within this many bp of it
# (0 bp if they overlap). 20 kb is a common choice in large-scale CRISPR-Cas
# surveys; the nearest-cas distance is also stored (cas_dist), so stricter
# windows can be re-applied later without rerunning the pipeline.
CAS_WINDOW = 20_000

# ---------------------------------------------------------------------------
# array typing from the cas genes around it
# ---------------------------------------------------------------------------
# explicit label written in the product, e.g. "type I-E CRISPR-associated protein Cse1"
TYPE_LABEL = re.compile(r"\btype\s+(VI|IV|V|III|II|I)(?:-([A-G]))?\b", re.I)

# cas-style names found in gene / product text (cas1, Cas9, Cse1, CasA, Csm3, Cmr4, Cpf1 ...)
TOKEN = re.compile(
    r"\b(cas\d+[a-z]?\d?|cas[a-e]|cse\d|csy\d|csm\d|cmr\d|csd\d|csc\d|csh\d|csb\d|csf\d|csn\d|csa\d|cpf1|c2c\d|casx)\b",
    re.I,
)

# (regex on the lower-case name, type, subtype or None); first match wins.
# Generic adaptation/processing genes (cas1, cas2, cas4, cas5, cas6, cas7 ...) carry
# no type information and are deliberately not listed.
SIGNATURES = [
    (r"^(cse[1-4]|cas[a-e]|cas[5-8]e)$",        "I",   "I-E"),
    (r"^(csy[1-4]|cas[5-8]f)$",                 "I",   "I-F"),
    (r"^(csd[12]|cas[5-8]c)$",                  "I",   "I-C"),
    (r"^(csc[1-3]|cas[5-8]d|cas10d)$",          "I",   "I-D"),
    (r"^(csh[12]|cas[5-8]b\d?)$",               "I",   "I-B"),
    (r"^(csb[1-3]|cas8u\d?)$",                  "I",   "I-U"),
    (r"^(csa[25]|cas[5-8]a\d?)$",               "I",   "I-A"),
    (r"^cas3\w*$",                              "I",   None),
    (r"^csm[1-6]$",                             "III", "III-A"),
    (r"^cmr[1-8]$",                             "III", "III-B"),
    (r"^cas10$",                                "III", None),
    (r"^csn2$",                                 "II",  "II-A"),
    (r"^(cas9|csn1)$",                          "II",  None),
    (r"^(cas12a|cpf1)$",                        "V",   "V-A"),
    (r"^(cas12b|c2c1)$",                        "V",   "V-B"),
    (r"^(cas12\w*|c2c[3-9]|casx)$",             "V",   None),
    (r"^(cas13\w*|c2c2)$",                      "VI",  None),
    (r"^csf[1-4]$",                             "IV",  None),
]
_SIGS = [(re.compile(rx), t, s) for rx, t, s in SIGNATURES]


def feature_labels(gene, product):
    """Set of (type, subtype) hints carried by one cas feature."""
    labels = set()
    names = set()
    gene = gene if isinstance(gene, str) else None          # NaN from missing ids
    product = product if isinstance(product, str) else None
    if gene:
        names.add(gene.lower())
    if product:
        m = TYPE_LABEL.search(product)
        if m:
            t = m.group(1).upper()
            labels.add((t, f"{t}-{m.group(2).upper()}" if m.group(2) else None))
        names.update(x.lower() for x in TOKEN.findall(product))
    for name in names:
        for rx, t, s in _SIGS:
            if rx.match(name):
                labels.add((t, s))
                break
    return labels


def call_type(labels):
    """Collapse the labels of all cas genes around one array into one string."""
    out = {s if s else t for t, s in labels}
    # a bare type label is redundant if a subtype of the same type is present
    out = {x for x in out if not (("-" not in x) and any(y.startswith(x + "-") for y in out))}
    return "+".join(sorted(out)) if out else "unclassified_cas"


def load_cas_index(gff_csv_path: str, genes_csv_path: str, products_csv_path: str) -> dict:
    """contig_id -> (starts, ends, labels) for every feature flagged is_cas."""
    gff = pd.read_csv(gff_csv_path,
                      usecols=["contig_id", "start_pos", "end_pos", "gene_id", "product_id", "is_cas"])
    gff = gff[gff["is_cas"] == 1]
    genes = pd.read_csv(genes_csv_path).set_index("gene_id")["gene"]
    products = pd.read_csv(products_csv_path).set_index("product_id")["product"]
    gff = gff.assign(gene=gff["gene_id"].map(genes), product=gff["product_id"].map(products))

    index = {}
    for cid, g in gff.groupby("contig_id", sort=False):
        index[cid] = (
            g["start_pos"].to_numpy(),
            g["end_pos"].to_numpy(),
            [feature_labels(a, b) for a, b in zip(g["gene"], g["product"])],
        )
    return index


def array_type_for(cas_index: dict, contig_id, a_start: int, a_end: int, window: int = CAS_WINDOW):
    """Returns (array_type, nearest_cas_dist).

    array_type is "isolated" if no cas gene lies within `window` bp of the array,
    otherwise the cas type/subtype (e.g. "I-E", "II", "I-F+III-B") or
    "unclassified_cas" if only generic cas genes (cas1, cas2 ...) are around.
    nearest_cas_dist is the distance to the nearest cas gene on the contig
    (None if the contig has no cas gene at all).
    """
    entries = cas_index.get(contig_id)
    if entries is None:
        return "isolated", None
    starts, ends, labels = entries
    dist = np.maximum(0, np.maximum(starts - a_end, a_start - ends))
    nearest = int(dist.min())
    near = np.nonzero(dist <= window)[0]
    if len(near) == 0:
        return "isolated", nearest
    return call_type(set().union(*(labels[i] for i in near))), nearest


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

def build_spacer_table(spacer_files, contigmap_csv_path: str, gff_csv_path: str,
                       genes_csv_path: str, products_csv_path: str,
                       spacerseq_csv_path: str, spacerinfo_csv_path: str, repseq_csv_path: str) -> None:
    
    contigmap = load_contig_id(contigmap_csv_path)
    length_dict = load_contig_length(contigmap_csv_path)
    gff_map = load_gff_map(gff_csv_path)
    cas_index = load_cas_index(gff_csv_path, genes_csv_path, products_csv_path)
    array_cache = {}   # (contig_id, array_id) -> (array_type, cas_dist); one typing per array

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

            # array type from the cas genes around the whole array (typed once per array)
            key = (contig_id, array_id)
            if key not in array_cache:
                array_cache[key] = array_type_for(
                    cas_index, contig_id,
                    int(arrays["start"].iloc[array_id]), int(arrays["end"].iloc[array_id]))
            array_type, cas_dist = array_cache[key]

            rows_info.append([contig_id,
                              array_id, dict_spacers[spacer_seq],
                              start_spacer,
                              end_spacer,
                              #  get_bin_id(start_spacer, end_spacer, length_dict[contig_name]),
                              best_bin_id(gff_map, contig_id, start_spacer, end_spacer),
                              dict_reps[rep_seq],
                              array_type,
                              cas_dist])
            offset += len(spacer_seq)

    with open(spacerinfo_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["contig_id", "array_id", "spacer_id", "start_spacer", "end_spacer", "bin_id", "rep_id",
                         "array_type", "cas_dist"])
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

    counts = pd.Series([v[0] for v in array_cache.values()]).value_counts()
    print(f"Array types (window {CAS_WINDOW} bp):\n{counts.to_string()}\n")

spacer_files = glob.glob(os.path.join(snakemake.input["minced_proc"], "*_spacers.fa"))
contigmap_csv_path = snakemake.input["contigmap_csv"]
gff_csv_path = snakemake.input["gff_csv"]
genes_csv_path = snakemake.input["genes_csv"]
products_csv_path = snakemake.input["products_csv"]
spacerseq_csv_path = snakemake.output["spacerseq_csv"]
spacerinfo_csv_path = snakemake.output["spacerinfo_csv"]
repseq_csv_path = snakemake.output["repseq_csv"]

build_spacer_table(spacer_files, contigmap_csv_path, gff_csv_path, genes_csv_path, products_csv_path,
                   spacerseq_csv_path, spacerinfo_csv_path, repseq_csv_path)
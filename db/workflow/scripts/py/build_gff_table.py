import gzip
from glob import glob
from pathlib import Path
import csv
import sys
import traceback

KEEP_TYPES = {"CDS", "pseudogene", "mobile_genetic_element", "ncRNA", "rRNA", "tRNA", "origin_of_replication"}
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

def build_gff_table(gff3_files, gff_csv_path):
    fieldnames = ["fname", "bin_id", "seqid", "feature_type", "start_pos", "end_pos", "strand", "gene", "product", "is_phage"]

    with open(gff_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(fieldnames)

        for gff3_file in gff3_files:
            path = Path(gff3_file)
            
            records, seq_lengths = parse_gff3(path)
            for rec in records:
                writer.writerow([
                    rec["file"],
                    get_bin_id(rec["start"], rec["end"], seq_lengths[rec["seqid"]]),
                    rec["seqid"],
                    rec["type"],
                    rec["start"],
                    rec["end"],
                    rec["strand"],
                    rec["gene"],
                    rec["product"],
                    rec["is_phage"]
                ])

gff_files = snakemake.input["anno_gff"]
gff_csv_path = snakemake.output["gff_csv"]
log = snakemake.log[0]

with open(log, 'w') as log_f:
    sys.stderr = log_f

    try:
        build_gff_table(gff_files, gff_csv_path)
    except Exception:
        traceback.print_exc(file=log_f)
        log_f.flush()
        raise

#!/usr/bin/env python3
import csv
import gzip
import os
import re
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed

from Bio import SeqIO
from Bio.Seq import Seq
from Bio.SeqRecord import SeqRecord

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

LOCATION_RE = re.compile(r"^(\S+)\s+(\d+)-(\d+)$")
SPLIT_RE = re.compile(r"[\s|]+")

# Set once per worker process via the pool initializer
_OUTDIR = None
_FA_DIR = None

def _init_worker(outdir, fa_dir):
    global _OUTDIR, _FA_DIR
    _OUTDIR = outdir
    _FA_DIR = fa_dir

def parse_locations(field: str):
    entries = []
    for chunk in field.split("|"):
        chunk = chunk.strip()
        if not chunk:
            entries.append(None)
            continue
        m = LOCATION_RE.match(chunk)
        if not m:
            entries.append(None)
            continue
        contig, n1, n2 = m.group(1), int(m.group(2)), int(m.group(3))
        entries.append((contig, min(n1, n2) - 1, max(n1, n2)))
    return entries


def split_field(field: str):
    field = field.strip()
    return [tok for tok in SPLIT_RE.split(field) if tok] if field else []


def count_spacers(field: str):
    return [len(chunk.split()) if chunk.strip() else 0 for chunk in field.split("|")]


def parse_repeats(field: str):
    return [chunk.strip() for chunk in field.split("|")]

def load_fasta_gz(path):
    """contig ID -> (full header description, sequence). The description is kept so that
    downstream steps (e.g. is_plasmid in build_contigmap_table) still see it after masking."""
    with gzip.open(path, "rt") as f:
        return {rec.id: (rec.description, str(rec.seq)) for rec in SeqIO.parse(f, "fasta")}

def write_fasta_gz(path, contigs):
    # rec.description already starts with the ID, so Biopython writes the original header line;
    # the sequence name (first word) is unchanged
    records = [SeqRecord(Seq(seq), id=cid, description=desc) for cid, (desc, seq) in contigs.items()]
    with gzip.open(path, "wt") as out:
        SeqIO.write(records, out, "fasta")

def mask_regions(seq, regions):
    seq_chars = list(seq)
    n = len(seq_chars)
    for start, end in regions:
        start, end = max(0, start), min(n, end)
        for i in range(start, end):
            seq_chars[i] = "N"
    return "".join(seq_chars)

def mask_genome(in_fa_file, out_fa_file, locations):
    contigs = load_fasta_gz(in_fa_file)
    regions_by_contig = {}
    for loc in locations:
        if loc is None:
            continue
        contig, start, end = loc
        regions_by_contig.setdefault(contig, []).append((start, end))
    for contig, regions in regions_by_contig.items():
        desc, seq = contigs[contig]
        contigs[contig] = (desc, mask_regions(seq, regions))
        
    write_fasta_gz(out_fa_file, contigs)

def process_row(row):
    accession = row["Sequence_ID"].strip()
    has_crispr = row.get("Has_CRISPR", "").strip().lower() == "true"

    arrays_path = os.path.join(_OUTDIR, accession + "_arrays.bed")
    spacers_path = os.path.join(_OUTDIR, accession + "_spacers.fa")
    in_fa_file = os.path.join(_FA_DIR, accession, accession + "_genomic_no_lcl.fna.gz")
    out_fa_file = os.path.join(_FA_DIR, accession, accession + "_genomic_no_lcl_masked.fna.gz")

    if not has_crispr:
        open(arrays_path, "w").close()
        open(spacers_path, "w").close()
        shutil.copyfile(in_fa_file, out_fa_file)
        return None

    locations = parse_locations(row.get("Array_locations", ""))
    seqs = split_field(row.get("Spacers", ""))
    spacer_counts = count_spacers(row.get("Spacers", ""))
    repeats = parse_repeats(row.get("Repeat_sequences", ""))

    # Write arrays info to bed file
    with open(arrays_path, "w") as out:
        for i, loc in enumerate(locations):
            if loc is None:
                continue
            contig, start, end = loc
            n_spacers = spacer_counts[i] if i < len(spacer_counts) else ""
            repeat = repeats[i] if i < len(repeats) else ""
            out.write(f"{contig}\t{start}\t{end}\t{n_spacers}\t{repeat}\n")

    # Write spacers to fasta file
    with open(spacers_path, "w") as out:
        for seq in seqs:
            out.write(f">{seq}\n{seq}\n")

    # Mask the genome where the arrays are
    mask_genome(in_fa_file, out_fa_file, locations)

    return accession
    
summary = snakemake.input["filtered_arrays"]
fa_dir = snakemake.input["fa_dir"]
outdir = snakemake.output["minced_proc"]
n_workers = snakemake.threads

os.makedirs(outdir, exist_ok=True)

with open(summary, newline="") as f:
    reader = csv.DictReader(f, delimiter="\t")
    rows = [row for row in reader]

written = 0
with ProcessPoolExecutor(max_workers=n_workers, initializer=_init_worker, initargs=(outdir, fa_dir)) as pool:
    futures = [pool.submit(process_row, row) for row in rows]
    for fut in as_completed(futures):
        result = fut.result()
        written += 1

print(f"Wrote output for {written} accessions to '{outdir}'")
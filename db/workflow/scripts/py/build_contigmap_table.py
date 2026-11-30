import glob
import gzip
import csv
import os
import sys
import traceback

from pathlib import Path
from Bio import SeqIO

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

def get_genome_name(fasta_path: Path) -> str:
    """Derive a genome accession from the filename, e.g.
    'GCF_000005845.2_genomic.fna.gz' -> 'GCF_000005845.2'
    """
    name = fasta_path.name
    if name.endswith("_genomic_no_lcl_masked.fna.gz"):
        name = name[: -len("_genomic_no_lcl_masked.fna.gz")]
    elif name.endswith("_genomic_no_lcl.fna.gz"):
        name = name[: -len("_genomic_no_lcl.fna.gz")]
    return name

def get_contig_length(fasta_path: Path, contig_name: str) -> int:
    for record in SeqIO.parse(fasta_path, "fasta"):
        if record.id == contig_name:
            return len(record.seq)

def extract_contig_map(fa_files) -> tuple[dict, dict, dict]:
    acc_dict = {}
    length_dict = {}
    plasmid_dict = {}
    for fa_file in fa_files:
        fa_path = Path(fa_file)
        genome_name = get_genome_name(fa_path)

        with gzip.open(fa_path, "rt") as f:
            contig_id = None
            length = 0
            for line in f:
                if line.startswith(">"):
                    if contig_id is not None:
                        length_dict[contig_id] = length
                    contig_id = line[1:].split()[0]
                    acc_dict[contig_id] = genome_name
                    plasmid_dict[contig_id] = 1 if "plasmid" in line.lower() else 0
                    length = 0
                else:
                    length += len(line.strip())
            if contig_id is not None:
                length_dict[contig_id] = length
    return acc_dict, length_dict, plasmid_dict

def build_chrommap_table(fa_files, chrommap_csv_path: str) -> None:
    acc_dict, length_dict, plasmid_dict = extract_contig_map(fa_files)

    # Sort contig names and assign IDs based on sorted order
    sorted_contigs = sorted(acc_dict.keys())
    contig_id_map = {contig: idx for idx, contig in enumerate(sorted_contigs, start=1)}

    with open(chrommap_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["contig_id", "contig_name", "fname", "contig_length", "is_plasmid"])  # header row
        for contig_name in sorted_contigs:
            writer.writerow([contig_id_map[contig_name], contig_name, acc_dict[contig_name], length_dict[contig_name], plasmid_dict[contig_name]])

fa_files = glob.glob(os.path.join(snakemake.input["fa_dir"], "*", "*_genomic_no_lcl_masked.fna.gz"))
contigmap_csv_path = snakemake.output["contigmap_csv"]

build_chrommap_table(fa_files, contigmap_csv_path)
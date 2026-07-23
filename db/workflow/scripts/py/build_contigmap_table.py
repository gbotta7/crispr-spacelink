import gzip
from pathlib import Path
import csv
import sys
import traceback

def get_genome_name(fasta_path: Path) -> str:
    """Derive a genome accession from the filename, e.g.
    'GCF_000005845.2_ASM584v2_genomic.fna.gz' -> 'GCF_000005845.2'
    """
    name = fasta_path.name
    if name.endswith("_genomic.fna.gz"):
        name = name[: -len("_genomic.fna.gz")]
    parts = name.split("_")
    return "_".join(parts[:2])


def extract_contig_map(fa_files) -> dict:
    """
    Returns a dict: {contig_accession: genome_filename}
    """
    chrom_dict = {}

    for fa_file in fa_files:
        fa_path = Path(fa_file)
        genome_name = get_genome_name(fa_path)
        
        with gzip.open(fa_path, "rt") as f:
            for line in f:
                if not line.startswith(">"):
                    continue  # skip sequence lines, only headers matter here

                header = line[1:].strip()
                chrom_id = header.split()[0]  # first token = accession
                chrom_dict[chrom_id] = genome_name

    return chrom_dict


def build_chrommap_table(fa_files, chrommap_csv_path: str) -> None:
    chrom_dict = extract_contig_map(fa_files)

    with open(chrommap_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["contig_name", "fname"])  # header row, adjust to your data
        for key, value in chrom_dict.items():
            writer.writerow([key, value])


fa_files = snakemake.input["genome_fa"]
contigmap_csv_path = snakemake.output["contigmap_csv"]
log = snakemake.log[0]

with open(log, 'w') as log_f:
    sys.stderr = log_f

    try:
        build_chrommap_table(fa_files, contigmap_csv_path)
    except Exception:
        traceback.print_exc(file=log_f)
        log_f.flush()
        raise
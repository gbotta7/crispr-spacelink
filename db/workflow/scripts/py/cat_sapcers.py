#!/usr/bin/env python3
import os
import sys

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

def get_contig_names(bed_file):
    contigs = []
    with open(bed_file) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            fields = line.split("\t")
            contigs.append(fields[0])
    return contigs


def read_fasta(path):
    header = None
    seq_lines = []
    with open(path) as f:
        for line in f:
            line = line.rstrip("\n")
            if not line:
                continue
            if line.startswith(">"):
                if header is not None:
                    yield header, "".join(seq_lines)
                header = line[1:]
                seq_lines = []
            else:
                seq_lines.append(line)
    if header is not None:
        yield header, "".join(seq_lines)


with open(snakemake.output["all_spacers"], "w") as out:
    indir = snakemake.input["minced_proc"]
    for sample in snakemake.params["samples"]:
        bed = os.path.join(indir, f"{sample}_arrays.bed")
        contig_names = get_contig_names(bed)

        fa = os.path.join(indir, f"{sample}_spacers.fa")
        for i, (header, sequence) in enumerate(read_fasta(fa)):
            if i < len(contig_names):
                contig_name = contig_names[i]
            else:
                contig_name = contig_names[-1]
            out.write(f">{contig_name}:{sequence}\n")
            out.write(f"{sequence}\n")

print(f"Done. Wrote combined FASTA to {snakemake.output['all_spacers']}")
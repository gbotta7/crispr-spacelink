import csv
import gzip
import os
import sys
from collections import defaultdict

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

# Per-array fields: arrays separated by "|", items inside an array separated by " ".
PIPE_COLS = ["Spacers", "Spacer_IDs", "Array_IDs", "Array_locations", "Repeat_sequences", "Array_CRISPR_types", "Array_repeats", "Array_repeat_score"]


def read_cds(gff_path):
    """Return dict: contig -> list of (start, end) for all CDS features."""
    cds = defaultdict(list)
    with gzip.open(gff_path, "rt") as fh:
        for line in fh:
            f = line.split("\t")
            if len(f) <= 8 or f[2] != "CDS":
                continue
            cds[f[0]].append((int(f[3]), int(f[4])))
    return cds


def covered_fraction(intervals, start, end):
    """Fraction of [start, end] covered by the union of the given (s, e) intervals."""
    clipped = sorted((max(s, start), min(e, end)) for s, e in intervals if s <= end and e >= start)
    covered, cur_s, cur_e = 0, None, None
    for s, e in clipped:
        if cur_e is None or s > cur_e + 1:
            if cur_e is not None:
                covered += cur_e - cur_s + 1
            cur_s, cur_e = s, e
        else:
            cur_e = max(cur_e, e)
    if cur_e is not None:
        covered += cur_e - cur_s + 1
    return covered / (end - start + 1)


def parse_location(loc):
    """'contig a-b' -> (contig, a, b); a > b means the array is on the minus strand."""
    contig, rng = loc.rsplit(" ", 1)
    a, b = (int(x) for x in rng.split("-"))
    return contig, a, b


def remove_fp_arrays(table, gff_dir, out_table, out_removed, max_cds_fraction):
    n_in = n_removed = 0
    with open(table) as fin, open(out_table, "w", newline="") as fout, \
         open(out_removed, "w", newline="") as frem:

        reader = csv.DictReader(fin, delimiter="\t")
        writer = csv.DictWriter(fout, fieldnames=reader.fieldnames, delimiter="\t", lineterminator="\n")
        writer.writeheader()
        rem = csv.writer(frem, delimiter="\t", lineterminator="\n")
        rem.writerow(["Sequence_ID", "Array_ID", "Location", "Array_CRISPR_type", "Array_length", "CDS_fraction"])

        for row in reader:
            if row["Has_CRISPR"] != "True" or int(row["Array_count"]) == 0:
                writer.writerow(row)
                continue

            n_arr = int(row["Array_count"])
            cols = {c: row[c].split("|") for c in PIPE_COLS}

            gff = os.path.join(gff_dir, row["Sequence_ID"], "genomic.gff.gz")
            cds = read_cds(gff)

            keep = []
            for i in range(n_arr):
                n_in += 1
                contig, a, b = parse_location(cols["Array_locations"][i])
                s, e = min(a, b), max(a, b)

                frac = covered_fraction(cds.get(contig, []), s, e)
                if frac > max_cds_fraction:
                    n_removed += 1
                    rem.writerow([row["Sequence_ID"], cols["Array_IDs"][i], cols["Array_locations"][i],
                                  cols["Array_CRISPR_types"][i], e - s + 1, f"{frac:.3f}"])
                else:
                    keep.append(i)

            row["Array_count"] = str(len(keep))
            row["Has_CRISPR"] = "True" if keep else "False"
            for c in PIPE_COLS:
                row[c] = "|".join(cols[c][i] for i in keep)
            writer.writerow(row)

    print(f"{n_removed} of {n_in} arrays removed (CDS covers > {max_cds_fraction:.0%} of the array)")


remove_fp_arrays(os.path.join(snakemake.input["minced_outdir"], "PROCESSED/CRISPR_summary_table.txt"),
                 snakemake.input["gff_dir"],
                 snakemake.output["filtered_arrays"],
                 snakemake.output["removed_arrays"],
                 snakemake.params["max_cds_fraction"])
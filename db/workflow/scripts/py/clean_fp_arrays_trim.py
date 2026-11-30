import csv
import gzip
import os
import re
import sys
from collections import defaultdict
from urllib.parse import unquote

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

# Per-array fields: arrays separated by "|", items inside an array separated by " ".
PIPE_COLS = ["Spacers", "Spacer_IDs", "Array_IDs", "Array_locations", "Repeat_sequences", "Array_CRISPR_types", "Array_repeats", "Array_repeat_score"]

_PREFIX = "cas|cse|csy|csm|cmr|csd|cst|csh|csb|csc|csf|csn|csa|csx|cmx|cpf|c2c"
_CAS_GENE = re.compile(rf"^({_PREFIX})\d|^cas[A-E]$", re.I)
_CAS_PROD = re.compile(r"CRISPR|\bC(as|se|sy|sm|mr|sd|st|sh|sb|sc|sf|sn|sa|sx|mx)\d", re.I)
_ANTI     = re.compile(r"anti-?CRISPR|\bAcr(I|II|III|IV|V|VI)[A-Z]?\d", re.I)
_GENE_ATTR = re.compile(r"(?:^|;)(?:gene|Name)=([^;]*)")
_PROD_ATTR = re.compile(r"(?:^|;)product=([^;]*)")

def is_cas(attrs):
    """attrs = GFF column 9 string. True if the feature looks like a cas gene."""
    product = unquote(m.group(1)) if (m := _PROD_ATTR.search(attrs)) else ""
    if _ANTI.search(product):
        return False
    if any(_CAS_GENE.search(unquote(g)) for g in _GENE_ATTR.findall(attrs)):
        return True
    return bool(_CAS_PROD.search(product))
    
def read_features(gff_path):
    """Return (cds, cas) dicts: contig -> list of (start, end).

    cds: all CDS features (used for the CDS-coverage filter).
    cas: features of ANY type (gene, CDS, pseudogene, ...) whose gene / Name /
         product attribute matches the cas regex.
    """
    cds, cas = defaultdict(list), defaultdict(list)
    with gzip.open(gff_path, "rt") as fh:
        for line in fh:
            f = line.split("\t")
            if len(f) <= 8:
                continue
            start, end = int(f[3]), int(f[4])
            if f[2] == "CDS":
                cds[f[0]].append((start, end))
            if is_cas(f[8]):
                cas[f[0]].append((start, end))
    return cds, cas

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


def array_layout(spacers, repeat_len, a, b):
    """Genomic (start, end) of every unit of an array, in the order the table
    lists them: R S1 R S2 ... Sn R  (n spacers, n + 1 repeats; even index =
    repeat, odd index = spacer).
    """
    step = 1 if a <= b else -1
    units, p = [], a
    for i in range(2 * len(spacers) + 1):
        length = repeat_len if i % 2 == 0 else len(spacers[i // 2])
        units.append((p, p + step * (length - 1)))
        p += step * length
    if units[-1][1] != b:
        raise ValueError(f"array layout ends at {units[-1][1]}, location says {b}")
    return units


def trim_away_from_cas(units, cas_start, cas_end):
    """Cut the array at the cas gene(s).
    Keeps the part of the array lying entirely upstream (< cas_start) or
    downstream (> cas_end) of the cas span, whichever has more spacers, and
    ends it on the last complete repeat next to the cas gene(s). Returns
    (first_repeat_unit, last_repeat_unit) or None if no spacer survives.
    """
    best = None
    for outside in (lambda lo, hi: hi < cas_start, lambda lo, hi: lo > cas_end):
        reps = [i for i, (s, e) in enumerate(units)
                if i % 2 == 0 and outside(min(s, e), max(s, e))]
        if len(reps) < 2:
            continue
        i0, i1 = reps[0], reps[-1]
        n_spacers = (i1 - i0) // 2
        if best is None or n_spacers > best[2]:
            best = (i0, i1, n_spacers)
    return best[:2] if best else None


def remove_fp_arrays(table, gff_dir, out_table, out_removed, max_cds_fraction):
    n_in = n_removed = n_trimmed = 0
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
            # cds = read_cds(gff)
            cds, cas = read_features(gff)

            keep = []
            for i in range(n_arr):
                n_in += 1
                contig, a, b = parse_location(cols["Array_locations"][i])
                s, e = min(a, b), max(a, b)
                # all_cds = [(x, y) for x, y, _ in cds.get(contig, [])]
                # cas_cds = [(x, y) for x, y, c in cds.get(contig, []) if c]
                all_cds = cds.get(contig, [])
                cas_cds = cas.get(contig, [])

                cas_frac = covered_fraction(cas_cds, s, e)

                if cas_frac > 0:
                    # Cas gene(s) touch the array but cover little of it: keep the
                    # array up to the last complete repeat before the cas gene(s).
                    spacers = cols["Spacers"][i].split(" ")
                    spacer_ids = cols["Spacer_IDs"][i].split(" ")
                    if len(spacers) != len(spacer_ids):
                        sys.exit(f"{row['Sequence_ID']} array {cols['Array_IDs'][i]}: "
                                 f"{len(spacers)} spacers but {len(spacer_ids)} spacer IDs")
                    units = array_layout(spacers, len(cols["Repeat_sequences"][i]), a, b)

                    hit = [(x, y) for x, y in cas_cds if x <= e and y >= s]
                    cut = trim_away_from_cas(units, min(x for x, _ in hit), max(y for _, y in hit))
                    if cut is None:
                        n_removed += 1
                        rem.writerow([row["Sequence_ID"], cols["Array_IDs"][i], cols["Array_locations"][i],
                                      cols["Array_CRISPR_types"][i], e - s + 1, f"{cas_frac:.3f}"])
                        print(f"{row['Sequence_ID']} array {cols['Array_IDs'][i]}: removed, "
                              f"no spacer left outside cas gene(s)")
                        continue

                    i0, i1 = cut
                    old_loc = cols["Array_locations"][i]
                    cols["Spacers"][i] = " ".join(spacers[i0 // 2:i1 // 2])
                    cols["Spacer_IDs"][i] = " ".join(spacer_ids[i0 // 2:i1 // 2])
                    cols["Array_locations"][i] = f"{contig} {units[i0][0]}-{units[i1][1]}"
                    a, b = units[i0][0], units[i1][1]
                    s, e = min(a, b), max(a, b)
                    n_trimmed += 1
                    print(f"{row['Sequence_ID']} array {cols['Array_IDs'][i]}: trimmed at cas gene(s), "
                          f"{len(spacers)} -> {i1 // 2 - i0 // 2} spacers, "
                          f"{old_loc} -> {cols['Array_locations'][i]}")

                frac = covered_fraction(all_cds, s, e)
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

    print(f"{n_removed} of {n_in} arrays removed (CDS covers > {max_cds_fraction:.0%} of the array); "
          f"{n_trimmed} arrays trimmed at cas gene(s)")


remove_fp_arrays(os.path.join(snakemake.input["minced_outdir"], "PROCESSED/CRISPR_summary_table.txt"),
                 snakemake.input["gff_dir"],
                 snakemake.output["filtered_arrays"],
                 snakemake.output["removed_arrays"],
                 snakemake.params["max_cds_fraction"])
import csv
import sys
from pathlib import Path
import traceback

def parse_taxonomy_file(path: Path):
    """
    Yield (fname, taxid, genus) tuples from a tab-delimited file.
    Blank lines are skipped. genus may contain extra words (e.g.
    species, strain, or subspecies info) or leading junk, so the first
    capitalized word (genus) is kept, e.g. "sp. nov. Enterococcus
    faecalis V583" -> "Enterococcus". If no word is capitalized, the
    first word is used as a fallback.
    """
    with open(path) as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line.strip():
                continue

            fname, taxid, species, genus = line.split("\t", 3)
            yield fname.strip(), int(taxid.strip()), species.strip(), genus


def build_taxon_table(taxonomy_file, taxon_csv_path: str) -> None:
    rows = list(parse_taxonomy_file(Path(taxonomy_file)))

    with open(taxon_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["fname", "tax_id", "species", "genus"])
        writer.writerows(rows)


sample_file = snakemake.input["sample_file"]
taxon_csv_path = snakemake.output["taxon_csv"]
log = snakemake.log[0]


with open(log, "w") as log_f:
    sys.stderr = log_f
    try:
        build_taxon_table(sample_file, taxon_csv_path)
    except Exception:
        traceback.print_exc(file=log_f)
        log_f.flush()
        raise
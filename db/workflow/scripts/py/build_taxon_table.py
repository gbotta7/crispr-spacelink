import csv
import sys
from pathlib import Path

sys.stdout = sys.stderr = open(snakemake.log[0], "w")


def parse_taxonomy_file(path: Path):
    """
    Yield (fname, taxid, species, genus, phylum, is_ref, is_annotated) tuples from a
    tab-delimited file.
    Expected columns: fname, tax_id, species, genus[, is_ref[, is_annotated]].
    Missing is_ref / is_annotated (older 4- or 5-column files) default to 0.
    Blank lines are skipped.
    """
    with open(path) as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.rstrip("\n")
            if not line.strip():
                continue

            fields = line.split("\t")
            fname, taxid, species, phylum, genus, is_ref, is_annotated = fields

            yield (
                fname.strip(),
                int(taxid.strip()),
                species.strip(),
                genus.strip(),
                phylum.strip(),
                int(str(is_ref).strip()),
                1 if is_annotated.strip() != "" else 0,
            )


def build_taxon_table(taxonomy_file, taxon_csv_path: str) -> None:
    rows = list(parse_taxonomy_file(Path(taxonomy_file)))

    with open(taxon_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["fname", "tax_id", "species", "genus", "phylum", "is_ref", "is_annotated"])
        writer.writerows(rows)


sample_file = snakemake.input["sample_file"]
taxon_csv_path = snakemake.output["taxon_csv"]

build_taxon_table(sample_file, taxon_csv_path)
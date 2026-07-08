import sqlite3
import sys
from pathlib import Path


def parse_taxonomy_file(path: Path):
    """
    Yield (fname, taxid, org_name) tuples from a tab-delimited file.
    Blank lines are skipped. org_name may contain extra words (e.g.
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

            fname, taxid, org_name = line.split("\t", 2)
            words = org_name.strip().split()
            org_name = next((w for w in words if w[:1].isupper()), words[0])
            yield fname.strip(), int(taxid.strip()), org_name


def build_taxon_table(taxonomy_file, taxon_db_path: str) -> None:
    conn = sqlite3.connect(taxon_db_path)
    cur = conn.cursor()

    cur.execute("""
        CREATE TABLE IF NOT EXISTS taxon_table (
            fname      TEXT NOT NULL,
            tax_id      INTEGER NOT NULL,
            org_name   TEXT NOT NULL,
            PRIMARY KEY (fname, tax_id)
        )
    """)

    cur.execute("PRAGMA journal_mode = WAL")
    cur.execute("PRAGMA synchronous = NORMAL")

    rows = list(parse_taxonomy_file(Path(taxonomy_file)))

    cur.executemany(
        """
        INSERT INTO taxon_table (fname, tax_id, org_name)
        VALUES (?, ?, ?)
        """,
        rows,
    )

    # Useful for lookup by taxon name or tax_id later
    cur.execute("CREATE INDEX IF NOT EXISTS idx_taxon_fname ON taxon_table (fname)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_taxon_tax_id ON taxon_table (tax_id)")

    conn.commit()
    conn.close()


sample_file = snakemake.input["sample_file"]
taxon_db_path = snakemake.output["taxon_db"]
log = snakemake.log[0]

with open(log, "w") as log_f:
    sys.stderr = log_f
    build_taxon_table(sample_file, taxon_db_path)
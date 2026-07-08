import gzip
from glob import glob
from pathlib import Path
import sqlite3
import sys

KEEP_TYPES = {"CDS", "pseudogene", "mobile_genetic_element", "ncRNA", "rRNA", "tRNA", "origin_of_replication"}

def parse_attrs(attrs: str) -> dict:
    """Parse a GFF3 attributes column into a dict of key -> value."""
    parsed = {}
    for tag_val in attrs.split(";"):
        if "=" in tag_val:
            key, _, val = tag_val.partition("=")
            parsed[key] = val
    return parsed

def parse_gff3(path: Path) -> list[dict]:
    """Yield records from a GFF3 file as dicts."""
    opener = gzip.open(path, "rt") if path.suffix == ".gz" else open(path)
    records = []
    with opener as fh:
        product = None
        for line in fh:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            cols = line.split("\t")
            if len(cols) < 9:
                continue
            seqid, source, ftype, start, end, score, strand, phase, attrs = cols
            attr_dict = parse_attrs(attrs)
            
            if ftype == "CDS":
                product = attr_dict.get("product")
            if ftype not in KEEP_TYPES:
                continue

            if ftype == "mobile_genetic_element":
                product = attr_dict.get("mobile_element_type")
            elif ftype in ["ncRNA", "rRNA", "tRNA"]:
                product = attr_dict.get("product")
            elif ftype == "origin_of_replication":
                product = attr_dict.get("Note")
                
            records.append({
                "seqid": seqid,
                "type": ftype,
                "start": int(start),
                "end": int(end),
                "strand": strand,
                "gene": attr_dict.get("gene"),
                "product": product,
                "file": str(path.parent.name),
            })
    return records

def build_gff_db(gff3_files, gff_db_path):
    conn = sqlite3.connect(gff_db_path)
    cur = conn.cursor()

    cur.execute("""
        CREATE TABLE gff_table (
            fname        TEXT NOT NULL,
            seqid        TEXT NOT NULL,
            feature_type TEXT NOT NULL,
            start_pos    INTEGER NOT NULL,
            end_pos      INTEGER NOT NULL,
            strand       CHAR(1) CHECK (strand IN ('+', '-', '?')),
            gene         TEXT,
            product      TEXT,
            PRIMARY KEY (fname, seqid, feature_type, start_pos, end_pos, strand, gene, product)
        )
    """)

    cur.execute("PRAGMA journal_mode = WAL")
    cur.execute("PRAGMA synchronous = NORMAL")

    for path in gff3_files:
        path = Path(path)
        rows = []
        for rec in parse_gff3(path):
            rows.append((
                rec["file"],
                rec["seqid"],
                rec["type"],
                rec["start"],
                rec["end"],
                rec["strand"],
                rec["gene"],
                rec["product"]
            ))
        cur.executemany(
            "INSERT OR IGNORE INTO gff_table VALUES (?,?,?,?,?,?,?,?)", rows
        )

    # Create B-tree range index
    cur.execute("CREATE INDEX idx_range ON gff_table(fname, start_pos, end_pos)")
    conn.commit()
    conn.close()


gff_files = snakemake.input["anno_gff"]
gff_db_path = snakemake.output["gff_db"]
log = snakemake.log[0]

with open(log, 'w') as log_f:
    sys.stderr = log_f

    build_gff_db(gff_files, gff_db_path)

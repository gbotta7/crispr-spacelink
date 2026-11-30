import argparse
import csv
import re
import sqlite3
import sys
from pathlib import Path

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

SCHEMA = """
CREATE TABLE IF NOT EXISTS taxon_table (
    fname        TEXT NOT NULL UNIQUE,
    tax_id       INTEGER NOT NULL,
    species      TEXT NOT NULL,
    genus        TEXT NOT NULL,
    phylum       TEXT NOT NULL,
    is_ref       INTEGER NOT NULL DEFAULT 0,
    is_annotated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (fname, tax_id)
);

CREATE TABLE IF NOT EXISTS contigmap_table (
    contig_id   INTEGER PRIMARY KEY,
    contig_name TEXT NOT NULL,
    fname       TEXT NOT NULL,
    contig_length INTEGER NOT NULL,
    is_plasmid  INTEGER,
    FOREIGN KEY (fname) REFERENCES taxon_table (fname) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gff_table (
    contig_id    INTEGER NOT NULL,
    feature_type TEXT NOT NULL,
    bin_id       INTEGER NOT NULL,
    start_pos    INTEGER NOT NULL,
    end_pos      INTEGER NOT NULL,
    strand       CHAR(1) CHECK (strand IN ('+', '-', '?')),
    gene_id      INTEGER,
    product_id   INTEGER,
    is_phage     INTEGER,
    is_cas       INTEGER NOT NULL DEFAULT 0,
    is_acr       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (contig_id, feature_type, start_pos, end_pos, strand),
    FOREIGN KEY (contig_id) REFERENCES contigmap_table (contig_id) ON DELETE CASCADE,
    FOREIGN KEY (gene_id) REFERENCES gene_table (gene_id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES product_table (product_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gene_table (
    gene_id      INTEGER PRIMARY KEY,
    gene         TEXT
);

CREATE TABLE IF NOT EXISTS product_table (
    product_id   INTEGER PRIMARY KEY,
    product      TEXT
);

CREATE TABLE IF NOT EXISTS spacerseq_table (
    spacer_id       INTEGER PRIMARY KEY,
    spacer_seq      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spacerinfo_table (
    contig_id       INTEGER NOT NULL,
    array_id        INTEGER NOT NULL,
    spacer_id       INTEGER NOT NULL,
    start_spacer    INTEGER NOT NULL,
    end_spacer      INTEGER NOT NULL,
    bin_id          INTEGER NOT NULL,
    rep_id          INTEGER NOT NULL,
    array_type      TEXT,
    cas_dist        INTEGER,
    PRIMARY KEY (contig_id, array_id, spacer_id, start_spacer, end_spacer),
    FOREIGN KEY (contig_id) REFERENCES contigmap_table (contig_id) ON DELETE CASCADE,
    FOREIGN KEY (spacer_id) REFERENCES spacerseq_table (spacer_id) ON DELETE CASCADE,
    FOREIGN KEY (rep_id) REFERENCES repseq_table (rep_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS repseq_table (
    rep_id       INTEGER PRIMARY KEY,
    rep_seq      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS graph_table (
    contig_id_src  INTEGER NOT NULL,
    contig_id_dst  INTEGER NOT NULL,
    spacer_id      INTEGER NOT NULL,
    start_hit      INTEGER NOT NULL,
    end_hit        INTEGER NOT NULL,
    bin_id         INTEGER,
    strand_hit     TEXT CHECK (strand_hit IN ('+', '-')),
    auto           INTEGER,
    PRIMARY KEY (contig_id_src, contig_id_dst, spacer_id, start_hit, end_hit, strand_hit),
    FOREIGN KEY (contig_id_src) REFERENCES contigmap_table (contig_id) ON DELETE CASCADE,
    FOREIGN KEY (contig_id_dst)  REFERENCES contigmap_table (contig_id) ON DELETE CASCADE,
    FOREIGN KEY (spacer_id) REFERENCES spacerseq_table (spacer_id) ON DELETE CASCADE
);
"""

INDEXES = """
CREATE INDEX IF NOT EXISTS idx_gff_bin ON gff_table (contig_id, bin_id);
CREATE INDEX IF NOT EXISTS idx_gff_feature_type ON gff_table(feature_type);
CREATE INDEX IF NOT EXISTS idx_gff_gene_id ON gff_table(gene_id);
CREATE INDEX IF NOT EXISTS idx_gff_product_id ON gff_table(product_id);
CREATE INDEX IF NOT EXISTS idx_gff_is_phage ON gff_table(is_phage);
CREATE INDEX IF NOT EXISTS idx_gff_is_cas ON gff_table(is_cas);
CREATE INDEX IF NOT EXISTS idx_gff_is_acr ON gff_table(is_acr);
CREATE INDEX IF NOT EXISTS idx_spacer_seq ON spacerseq_table (spacer_seq);
CREATE INDEX IF NOT EXISTS idx_taxon_fname ON taxon_table (fname);
CREATE INDEX IF NOT EXISTS idx_taxon_tax_id ON taxon_table (tax_id);
CREATE INDEX IF NOT EXISTS idx_taxon_species ON taxon_table (species);
CREATE INDEX IF NOT EXISTS idx_taxon_genus ON taxon_table (genus);
CREATE INDEX IF NOT EXISTS idx_taxon_phylum ON taxon_table (phylum);
CREATE INDEX IF NOT EXISTS idx_taxon_ref ON taxon_table (is_ref);
CREATE INDEX IF NOT EXISTS idx_taxon_anno ON taxon_table (is_annotated);
CREATE INDEX IF NOT EXISTS idx_graph_contig_id_src ON graph_table (contig_id_src);
CREATE INDEX IF NOT EXISTS idx_graph_contig_id_dst_bin ON graph_table (contig_id_dst, bin_id);
CREATE INDEX IF NOT EXISTS idx_graph_spacer ON graph_table (spacer_id);
CREATE INDEX IF NOT EXISTS idx_graph_auto ON graph_table (auto);
CREATE INDEX IF NOT EXISTS idx_contigmap_contig_id ON contigmap_table (contig_id);
CREATE INDEX IF NOT EXISTS idx_contigmap_fname ON contigmap_table (fname);
CREATE INDEX IF NOT EXISTS idx_contigmap_is_plasmid ON contigmap_table (is_plasmid);
CREATE INDEX IF NOT EXISTS idx_si_contig_array ON spacerinfo_table (contig_id, array_id);
CREATE INDEX IF NOT EXISTS idx_si_contig_spacer ON spacerinfo_table (contig_id, spacer_id);
CREATE INDEX IF NOT EXISTS idx_si_array_type ON spacerinfo_table (array_type);
"""

_PREFIX = "cas|cse|csy|csm|cmr|csd|cst|csh|csb|csc|csf|csn|csa|csx|cmx|cpf|c2c"
_CAS_GENE = re.compile(rf"^({_PREFIX})\d|^cas[A-E]$", re.I)
_CAS_PROD = re.compile(r"CRISPR|\bC(as|se|sy|sm|mr|sd|st|sh|sb|sc|sf|sn|sa|sx|mx)\d", re.I)
_ANTI     = re.compile(r"anti-?CRISPR|\bAcr(I|II|III|IV|V|VI)[A-Z]?\d", re.I)


def _is_cas_feature(gene, product) -> int:
    """1 if gene name or product description marks a cas protein (not anti-CRISPR)."""
    if product and _ANTI.search(product):
        return 0
    if gene and _CAS_GENE.search(gene):
        return 1
    if product and _CAS_PROD.search(product):
        return 1
    return 0

def _read_csv_rows(
    path: str, cols: set[str]
) -> list[dict]:
    """Read a CSV into a list of dicts, using its header row as keys.

    Fails loudly (instead of letting a mismatched header surface later as
    a cryptic sqlite3.ProgrammingError from executemany) if any required
    column is missing, and warns about columns that are neither required
    nor a recognized optional column, since those are silently ignored by
    the named-placeholder INSERTs below.
    """
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        header = set(reader.fieldnames or [])

        missing = cols - header
        if missing:
            raise ValueError(
                f"{path}: missing required column(s) {sorted(missing)}; "
                f"found columns {sorted(header)}"
            )

        extra = header - cols
        if extra:
            print(
                f"WARNING: {path} has unexpected column(s) {sorted(extra)} "
                f"that will be ignored during load",
                file=sys.stderr,
            )

        rows = list(reader)

        for i, row in enumerate(rows, start=2):  # start=2: header is line 1
            null_valued = [k for k in cols if row.get(k) is None]
            if null_valued:
                raise ValueError(
                    f"{path}: line {i} is missing value(s) for {null_valued} "
                    f"(row has fewer fields than the header)"
                )

        return rows


def _none_if_blank(value):
    """CSV has no NULL -- treat empty strings as SQL NULL for optional cols."""
    return value if value not in ("", None) else None


def _load_taxon(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(path, cols={"fname", "tax_id", "species", "genus", "phylum", "is_ref", "is_annotated"})
    conn.executemany(
        """
        INSERT OR IGNORE INTO taxon_table (fname, tax_id, species, genus, phylum, is_ref, is_annotated)
        VALUES (:fname, :tax_id, :species, :genus, :phylum, :is_ref, :is_annotated)
        """,
        rows,
    )


def _load_contigmap(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(path, cols={"contig_id", "contig_name", "fname", "contig_length", "is_plasmid"})
    conn.executemany(
        """
        INSERT OR IGNORE INTO contigmap_table (contig_id, contig_name, fname, contig_length, is_plasmid)
        VALUES (:contig_id, :contig_name, :fname, :contig_length, :is_plasmid)
        """,
        rows,
    )


def _load_gff(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(
        path,
        cols={"contig_id", "bin_id", "feature_type", "start_pos", "end_pos", "strand",
              "gene_id", "product_id", "is_phage", "is_cas", "is_acr"},
    )

    for row in rows:
        row["gene_id"] = _none_if_blank(row["gene_id"])
        row["product_id"] = _none_if_blank(row["product_id"])
        row["is_phage"] = _none_if_blank(row["is_phage"])

    conn.executemany(
        """
        INSERT OR IGNORE INTO gff_table
            (contig_id, bin_id, feature_type, start_pos, end_pos, strand, gene_id, product_id, is_phage, is_cas, is_acr)
        VALUES (:contig_id, :bin_id, :feature_type, :start_pos, :end_pos, :strand, :gene_id, :product_id, :is_phage, :is_cas, :is_acr)
        """,
        rows,
    )


def _load_genes(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(
        path,
        cols={"gene_id", "gene"},
    )
    conn.executemany(
        """
        INSERT OR IGNORE INTO gene_table
            (gene_id, gene)
        VALUES (:gene_id, :gene)
        """,
        rows,
    )

def _load_products(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(
        path,
        cols={"product_id", "product"},
    )
    conn.executemany(
        """
        INSERT OR IGNORE INTO product_table
            (product_id, product)
        VALUES (:product_id, :product)
        """,
        rows,
    )

def _load_spacer_seqs(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(path, cols={"spacer_id", "spacer_seq"})
    conn.executemany(
        """
        INSERT OR IGNORE INTO spacerseq_table (spacer_id, spacer_seq)
        VALUES (:spacer_id, :spacer_seq)
        """,
        rows,
    )

def _load_spacer_info(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(path, cols={"contig_id", "array_id", "spacer_id", "start_spacer", "end_spacer", "bin_id", "rep_id",
                                      "array_type", "cas_dist"})
    for row in rows:
        row["cas_dist"] = _none_if_blank(row["cas_dist"])   # blank = no cas gene on the contig
    conn.executemany(
        """
        INSERT OR IGNORE INTO spacerinfo_table
            (contig_id, array_id, spacer_id, start_spacer, end_spacer, bin_id, rep_id, array_type, cas_dist)
        VALUES (:contig_id, :array_id, :spacer_id, :start_spacer, :end_spacer, :bin_id, :rep_id, :array_type, :cas_dist)
        """,
        rows,
    )

def _load_rep_seqs(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(path, cols={"rep_id", "rep_seq"})
    conn.executemany(
        """
        INSERT OR IGNORE INTO repseq_table (rep_id, rep_seq)
        VALUES (:rep_id, :rep_seq)
        """,
        rows,
    )


def _load_graph(conn: sqlite3.Connection, path: str) -> None:
    rows = _read_csv_rows(
        path,
        cols={"contig_id_src", "contig_id_dst", "spacer_id", "start_hit", "end_hit", "bin_id", "strand_hit", "auto"},
    )
    conn.executemany(
        """
        INSERT OR IGNORE INTO graph_table
            (contig_id_src, contig_id_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit, auto)
        VALUES (:contig_id_src, :contig_id_dst, :spacer_id, :start_hit, :end_hit, :bin_id, :strand_hit, :auto)
        """,
        rows,
    )

def _prune_untouched_gff(conn: sqlite3.Connection) -> None:
    """Delete gff_table rows that are neither overlapped by a hit, nor a cas gene,
    nor an anti-CRISPR gene.

    A feature is kept if any of these holds:
      * its is_cas or is_acr flag is set (computed from the gene name /
        product when the GFF files were parsed), or
      * some hit in graph_table lands on the same contig
        (contig_id_dst) and bin (bin_id) and overlaps the feature
        interval (uses idx_graph_contig_id_dst_bin).
    """
    before = conn.execute("SELECT COUNT(*) FROM gff_table").fetchone()[0]

    conn.execute(
        """
        DELETE FROM gff_table
        WHERE is_cas = 0
          AND is_acr = 0
          AND NOT EXISTS (
              SELECT 1
              FROM graph_table p
              WHERE p.contig_id_dst = gff_table.contig_id
                AND p.bin_id = gff_table.bin_id
                AND p.start_hit <= gff_table.end_pos
                AND p.end_hit >= gff_table.start_pos
          )
        """
    )

    after = conn.execute("SELECT COUNT(*) FROM gff_table").fetchone()[0]
    print(f"Pruned gff_table: {before} -> {after} rows ({before - after} removed)\n")

ARRAY_EDGE_BP = 100   # a hit this close to the start/end of another CRISPR array (bp) condemns the source array


def _delete_bad_arrays(conn: sqlite3.Connection, label: str) -> None:
    """Delete every array listed in temp.bad_arrays (contig_id, array_id) together with
    its spacers, the hits of those spacers, and sequences nothing references anymore.

    Shared by all the array filters. A hit is kept if the same spacer still lives in a
    surviving array on its source contig. Drops temp.bad_arrays when done.
    """
    n_si = conn.execute("SELECT COUNT(*) FROM spacerinfo_table").fetchone()[0]
    n_pbg = conn.execute("SELECT COUNT(*) FROM graph_table").fetchone()[0]
    n_arrays = conn.execute("SELECT COUNT(*) FROM bad_arrays").fetchone()[0]

    conn.execute("DROP TABLE IF EXISTS temp.removed_spacers")

    # 2. Remember every (contig, spacer) belonging to those arrays
    conn.execute(
        """
        CREATE TEMP TABLE removed_spacers AS
        SELECT DISTINCT si.contig_id, si.spacer_id
        FROM spacerinfo_table si
        JOIN bad_arrays b
          ON b.contig_id = si.contig_id AND b.array_id = si.array_id
        """
    )

    # 3. Delete all spacers of the bad arrays
    conn.execute(
        """
        DELETE FROM spacerinfo_table
        WHERE EXISTS (
            SELECT 1 FROM bad_arrays b
            WHERE b.contig_id = spacerinfo_table.contig_id
              AND b.array_id = spacerinfo_table.array_id
        )
        """
    )

    # 4. Delete their hits, unless the same spacer still lives in a surviving array on that contig
    conn.execute(
        """
        DELETE FROM graph_table
        WHERE EXISTS (
            SELECT 1 FROM removed_spacers r
            WHERE r.contig_id = graph_table.contig_id_src
              AND r.spacer_id = graph_table.spacer_id
        )
        AND NOT EXISTS (
            SELECT 1 FROM spacerinfo_table s
            WHERE s.contig_id = graph_table.contig_id_src
              AND s.spacer_id = graph_table.spacer_id
        )
        """
    )

    # 5. Drop spacer / repeat sequences that nothing references anymore
    conn.execute(
        """
        DELETE FROM spacerseq_table
        WHERE NOT EXISTS (SELECT 1 FROM spacerinfo_table s
                          WHERE s.spacer_id = spacerseq_table.spacer_id)
          AND NOT EXISTS (SELECT 1 FROM graph_table p
                          WHERE p.spacer_id = spacerseq_table.spacer_id)
        """
    )
    conn.execute(
        """
        DELETE FROM repseq_table
        WHERE NOT EXISTS (SELECT 1 FROM spacerinfo_table s
                          WHERE s.rep_id = repseq_table.rep_id)
        """
    )

    conn.execute("DROP TABLE bad_arrays")
    conn.execute("DROP TABLE removed_spacers")

    m_si = conn.execute("SELECT COUNT(*) FROM spacerinfo_table").fetchone()[0]
    m_pbg = conn.execute("SELECT COUNT(*) FROM graph_table").fetchone()[0]
    print(
        f"{label}: removed {n_arrays} arrays; "
        f"spacerinfo_table {n_si} -> {m_si}, "
        f"graph_table {n_pbg} -> {m_pbg}\n"
    )


def _remove_rtrna_cas_arrays(conn: sqlite3.Connection) -> None:
    """Remove every CRISPR array that has at least one spacer hitting a
    rRNA, a tRNA, or a cas feature (judged by gene name and product).

    Must run BEFORE _prune_untouched_gff, since removing these hits can
    leave the corresponding gff rows untouched.
    """
    conn.create_function("is_cas_feature", 2, _is_cas_feature, deterministic=True)

    conn.execute("DROP TABLE IF EXISTS temp.bad_arrays")

    # 1. Arrays with >= 1 spacer hitting a rRNA, tRNA or cas feature
    conn.execute(
        """
        CREATE TEMP TABLE bad_arrays AS
        SELECT DISTINCT si.contig_id, si.array_id
        FROM graph_table p
        JOIN gff_table f
          ON f.contig_id = p.contig_id_dst
         AND f.bin_id = p.bin_id
         AND p.start_hit <= f.end_pos
         AND p.end_hit >= f.start_pos
        LEFT JOIN product_table pr ON pr.product_id = f.product_id
        LEFT JOIN gene_table g ON g.gene_id = f.gene_id
        JOIN spacerinfo_table si
          ON si.contig_id = p.contig_id_src
         AND si.spacer_id = p.spacer_id
        WHERE lower(pr.product) LIKE '%ribosomal%'
           OR lower(pr.product) LIKE '%trna%'
           OR is_cas_feature(g.gene, pr.product) = 1
        """
    )
    _delete_bad_arrays(conn, "rRNA/tRNA filter")


def _remove_arrays_near_array_edges(conn: sqlite3.Connection, edge_bp: int = ARRAY_EDGE_BP) -> None:
    """Remove every CRISPR array that has at least one spacer hitting a region within
    `edge_bp` bp of the start or end of ANOTHER CRISPR array.

    An array's extent is taken from its spacers: first spacer start to last spacer end.
    A hit counts if it overlaps [start - edge_bp, start + edge_bp] or
    [end - edge_bp, end + edge_bp] of a different array on the hit's target contig
    (inside or outside the array). Hits inside an array but farther from both ends do
    not count, and neither do hits on the spacer's own array.

    Arrays are judged against the arrays that exist when this runs (the rRNA/tRNA/cas
    arrays are already gone), and all removals are decided at once, not cascaded.
    Must run BEFORE _prune_untouched_gff.
    """
    conn.execute("DROP TABLE IF EXISTS temp.array_bounds")
    conn.execute("DROP TABLE IF EXISTS temp.bad_arrays")

    conn.execute(
        """
        CREATE TEMP TABLE array_bounds AS
        SELECT contig_id, array_id,
               MIN(start_spacer) AS arr_start,
               MAX(end_spacer)   AS arr_end
        FROM spacerinfo_table
        GROUP BY contig_id, array_id
        """
    )
    conn.execute("CREATE INDEX temp.idx_array_bounds_contig ON array_bounds (contig_id)")

    conn.execute(
        """
        CREATE TEMP TABLE bad_arrays AS
        SELECT DISTINCT si.contig_id, si.array_id
        FROM graph_table p
        JOIN spacerinfo_table si
          ON si.contig_id = p.contig_id_src
         AND si.spacer_id = p.spacer_id
        JOIN array_bounds a
          ON a.contig_id = p.contig_id_dst
        WHERE NOT (a.contig_id = si.contig_id AND a.array_id = si.array_id)
          AND (   (p.start_hit <= a.arr_start + :edge AND p.end_hit >= a.arr_start - :edge)
               OR (p.start_hit <= a.arr_end   + :edge AND p.end_hit >= a.arr_end   - :edge))
        """,
        {"edge": edge_bp},
    )
    conn.execute("DROP TABLE array_bounds")
    _delete_bad_arrays(conn, f"array-edge filter ({edge_bp} bp)")

def build_unified_db(
    contigmap_csv_path: str,
    gff_csv_path: str,
    genes_csv_path: str,
    products_csv_path: str,
    spacerseq_csv_path: str,
    spacerinfo_csv_path: str,
    repseq_csv_path: str,
    taxon_csv_path: str,
    graph_csv_path: str,
    unified_db_path: str
) -> None:
    out_path = Path(unified_db_path)
    if out_path.exists():
        out_path.unlink()

    conn = sqlite3.connect(unified_db_path)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")

    conn.executescript(SCHEMA)

    try:
        # 1. taxon_table
        _load_taxon(conn, taxon_csv_path)
        print("Loaded taxon_table\n")

        # 2. Tables with a direct, single-column dependency on taxon_table.
        _load_contigmap(conn, contigmap_csv_path)
        print("Loaded contigmap_table\n")
        _load_genes(conn, genes_csv_path)
        print("Loaded gene_table\n")
        _load_products(conn, products_csv_path)
        print("Loaded product_table\n")
        _load_gff(conn, gff_csv_path)
        print("Loaded gff_table\n")

        # 3. spacerseq_table
        _load_spacer_seqs(conn, spacerseq_csv_path)
        print("Loaded spacerseq_table\n")
        _load_rep_seqs(conn, repseq_csv_path)
        print("Loaded repseq_table\n")
        _load_spacer_info(conn, spacerinfo_csv_path)
        print("Loaded spacerinfo_table\n")

        # 4. graph_table
        _load_graph(conn, graph_csv_path)
        print("Loaded graph_table\n")

        conn.executescript(INDEXES)
        _remove_rtrna_cas_arrays(conn) # remove arrays where a spacer hits ribosomal or tRNA features
        _remove_arrays_near_array_edges(conn) # remove arrays where a spacer hits unannotated features within 100bp of another array
        _prune_untouched_gff(conn)
        conn.commit()

        # Remove old indices with all gff rows
        old_indexes = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type = 'index' AND sql IS NOT NULL"
            )
        ]
        for name in old_indexes:
            conn.execute(f'DROP INDEX IF EXISTS "{name}"')
        conn.commit()
        conn.execute("VACUUM")

        conn.executescript(INDEXES)
        conn.execute("ANALYZE")
        conn.commit()
    finally:
        conn.close()

contigmap_csv_path = snakemake.input["contigmap_csv"]
gff_csv_path = snakemake.input["gff_csv"]
genes_csv_path = snakemake.input["genes_csv"]
products_csv_path = snakemake.input["products_csv"]
spacerseq_csv_path = snakemake.input["spacerseq_csv"]
spacerinfo_csv_path = snakemake.input["spacerinfo_csv"]
repseq_csv_path = snakemake.input["repseq_csv"]
taxon_csv_path = snakemake.input["taxon_csv"]
graph_csv_path = snakemake.input["graph_csv"]
db_path = snakemake.output["db"]

build_unified_db(
    contigmap_csv_path,
    gff_csv_path,
    genes_csv_path,
    products_csv_path,
    spacerseq_csv_path,
    spacerinfo_csv_path,
    repseq_csv_path,
    taxon_csv_path,
    graph_csv_path,
    db_path
)
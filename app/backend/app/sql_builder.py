# =================================================================
# Every session's SQLite engine exists only to ATTACH the shared main
# db (see db.py's ensure_main_attached) and run read-only queries
# against it -- there's no per-browser "additions" data anymore, just
# a view onto the shared dataset.
#
# SESSION_SCHEMA below creates one TEMP VIEW per logical table, each
# simply aliasing the ATTACHed main db's real table
# (main_db.<table> -> <table>). This runs once, at session-engine
# creation (see session_manager.py's _build_engine) -- well before
# ensure_main_attached actually ATTACHes the main db. That ordering is
# safe: SQLite resolves a view's referenced tables lazily, only when
# the view is queried, not when it's created, so `main_db` doesn't
# need to exist yet for `CREATE VIEW ... FROM main_db.foo` to succeed.
#
# Because these are real views (not a WITH clause re-injected into
# every statement), every query anywhere in this app -- the query
# console, stats.py's chart aggregations, combined_table() below --
# can just refer to `taxon_table`, `gff_table`, etc. directly, with no
# awareness that the data physically lives in a separate ATTACHed db.
# =================================================================
SESSION_SCHEMA = """
CREATE TEMP VIEW taxon_table AS
    SELECT fname, tax_id, species, genus FROM main_db.taxon_table;

CREATE TEMP VIEW contigmap_table AS
    SELECT contig_name, fname FROM main_db.contigmap_table;

CREATE TEMP VIEW gene_table AS
    SELECT gene_id, gene FROM main_db.gene_table;

CREATE TEMP VIEW product_table AS
    SELECT product_id, product FROM main_db.product_table;

CREATE TEMP VIEW gff_table AS
    SELECT fname, bin_id, seqid, feature_type, start_pos, end_pos, strand, gene_id, product_id, is_phage
    FROM main_db.gff_table;

CREATE TEMP VIEW spacer_table AS
    SELECT spacer_id, spacer_seq FROM main_db.spacer_table;

CREATE TEMP VIEW graph_table AS
    SELECT fname_src, fname_dst, spacer_id, start_hit, end_hit, bin_id, strand_hit
    FROM main_db.panbacgraph_table;
"""
import sqlite3
import sys
from pathlib import Path

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

# One row per (contig, array). The array spans from the first to the last spacer, extended by one repeat on each side (arrays are R S1 R ... Sn R).
QUERY = """
SELECT
    c.fname,
    c.contig_name,
    si.array_id,
    MAX(1, MIN(MIN(si.start_spacer, si.end_spacer)) - MAX(length(r.rep_seq))) AS arr_start,
    MIN(MAX(si.end_spacer, si.start_spacer)) AS dummy,
    MAX(MAX(si.start_spacer, si.end_spacer)) + MAX(length(r.rep_seq)) AS arr_end,
    COUNT(DISTINCT si.start_spacer || ':' || si.end_spacer) AS n_spacers,
    MAX(si.array_type) AS array_type,
    MAX(si.start_spacer > si.end_spacer) AS is_minus
FROM spacerinfo_table si
JOIN contigmap_table c ON c.contig_id = si.contig_id
JOIN repseq_table    r ON r.rep_id    = si.rep_id
GROUP BY si.contig_id, si.array_id
ORDER BY c.fname, c.contig_name, arr_start
"""


def write_array_beds(db_path: str, out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    n_files = n_arrays = 0
    cur_fname, fh = None, None
    try:
        # One (possibly empty) BED per genome, including those without arrays
        all_fnames = [r[0] for r in conn.execute("SELECT fname FROM taxon_table")]
        for fname in all_fnames:
            (out / f"{fname}.bed").touch()
        n_files = len(all_fnames)

        for fname, contig, array_id, start, _, end, n_sp, atype, is_minus in conn.execute(QUERY):
            if fname != cur_fname:
                if fh:
                    fh.close()
                fh = open(out / f"{fname}.bed", "w")
                cur_fname = fname
            # DB coordinates are 1-based inclusive -> BED is 0-based half-open
            fh.write(f"{contig}\t{start - 1}\t{end}\n")
            n_arrays += 1
    finally:
        if fh:
            fh.close()
        conn.close()

    print(f"Wrote {n_arrays} arrays to {n_files} BED files in {out}")

write_array_beds(snakemake.input["db"], snakemake.output["bed_dir"])
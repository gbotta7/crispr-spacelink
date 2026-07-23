import csv
import sys
from pathlib import Path
import traceback


def parse_spacer_file(path: Path):
    """
    Yield spacer sequences from a FASTA file, skipping header lines.
    """
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith(">"):
                continue
            yield line

def build_spacer_table(spacer_files, spacer_csv_path: str) -> None:
    rows = []
    for spacer_file in spacer_files:
        spacer_path = Path(spacer_file)
        # source_fname = get_sample_name(spacer_path)

        u_spacers = set()
        for spacer_seq in parse_spacer_file(spacer_path):
            if spacer_seq not in u_spacers:
                u_spacers.add(spacer_seq)
                rows.append(spacer_seq)

    # Add spacerID
    rows = [(i, seq) for i, seq in enumerate(rows, start=1)]

    with open(spacer_csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["spacer_id", "spacer_seq"])
        writer.writerows(rows)


spacer_files = snakemake.input["spacers"]
spacers_csv_path = snakemake.output["spacers_csv"]
log = snakemake.log[0]

with open(log, "w") as log_f:
    sys.stderr = log_f
    try:
        build_spacer_table(spacer_files, spacers_csv_path)
    except Exception:
        traceback.print_exc(file=log_f)
        log_f.flush()
        raise

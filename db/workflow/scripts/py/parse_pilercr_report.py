import re
import os
import sys
import gzip
from collections import defaultdict

crispr_report = snakemake.input["crispr_report"]
in_fa_file = snakemake.input["genome_fa"]
out_fa_file = snakemake.output["mask_genome_fa"]
spacers_file = snakemake.output["spacers"]
arrays_file = snakemake.output["arrays"]
log = snakemake.log[0]

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

SPACER_RE = re.compile(
    r'\d+\s+\d+\s+[\d.]+\s+\d+\s+\S+\s+[A-Z.-]+\s+([A-Z-]{10,})'
)
ARRAY_RE = re.compile(
    r'^\s*(\d+)\s+(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)?\s*([A-Z-]+)\s*$'
)


def read_fasta(fh):
    """Minimal FASTA parser: yields (full_header, seq_id, sequence_str)."""
    header_full = None
    seq_id = None
    chunks = []
    for line in fh:
        if line and line[0] == '>':
            if seq_id is not None:
                yield header_full, seq_id, ''.join(chunks)
            header_full = line[1:].rstrip('\n')
            seq_id = header_full.split()[0] if header_full else ''
            chunks = []
        else:
            line = line.strip()
            if line:
                chunks.append(line)
    if seq_id is not None:
        yield header_full, seq_id, ''.join(chunks)


def write_fasta_record(out_fh, header_full, seq_str, width=60):
    out_fh.write('>' + header_full + '\n')
    n = len(seq_str)
    if n:
        out_fh.write('\n'.join(seq_str[i:i + width] for i in range(0, n, width)))
        out_fh.write('\n')


with open(log, 'w') as log_f:
    sys.stderr = log_f

    os.makedirs(os.path.dirname(spacers_file), exist_ok=True)

    try:
        with open(crispr_report, 'r') as f:
            content = f.read()

        # single pass: collect spacers and arrays together
        current_seq_id = None
        in_pos_section = False
        spacers = []  # (seq_id, spacer) in document order
        arrays = []   # (seq_id, bed_start, bed_end, n_spacers, rep_seq)

        for line in content.splitlines():
            if line.startswith(">"):
                current_seq_id = line[1:].strip().split()[0]
                continue

            if "SUMMARY BY POSITION" in line:
                in_pos_section = True
                continue

            if not in_pos_section:
                m = SPACER_RE.search(line)
                if m:
                    spacers.append((current_seq_id, m.group(1)))
            else:
                m = ARRAY_RE.match(line)
                if m:
                    if current_seq_id is None:
                        print(f"WARNING: array row found before any '>' header, skipping: {line}", file=sys.stderr)
                        continue
                    start = int(m.group(3))   # 1-based
                    length = int(m.group(4))
                    end = start - 1 + length
                    n_spacers = int(m.group(5)) - 1
                    rep_seq = m.group(9).strip('-')  # trim leading/trailing '-' only
                    # BED: 0-based start, half-open end (matches ropebwt3 output; pilercr is 1-based)
                    arrays.append((current_seq_id, start - 1, end, n_spacers, rep_seq))

        with open(spacers_file, 'w') as out:
            out.write(''.join(f'>{s},{seq_id}\n{s}\n' for seq_id, s in spacers))

        with open(arrays_file, 'w') as bed:
            bed.write(''.join(
                f"{seq_id}\t{start}\t{end}\t{n_spacers}\t{rep_seq}\n"
                for seq_id, start, end, n_spacers, rep_seq in arrays
            ))

        if spacers:
            print(f"Written {len(spacers)} spacers to {spacers_file}", file=sys.stderr)
            print(f"Written {len(arrays)} array regions to {arrays_file}", file=sys.stderr)
        else:
            print(f"No spacers found in {crispr_report}, printed empty spacers file", file=sys.stderr)
            print(f"No CRISPR arrays found in {crispr_report}, printed empty BED file", file=sys.stderr)

        # group masking regions per sequence id
        arrays_by_id = defaultdict(list)
        for seq_id, bed_start, bed_end, n_spacers, rep_seq in arrays:
            arrays_by_id[seq_id].append((bed_start, bed_end))

        # stream the genome: mask in-place with a bytearray, write as we go
        with gzip.open(in_fa_file, "rt") as in_ff, gzip.open(out_fa_file, "wt") as out_ff:
            for header_full, seq_id, seq_str in read_fasta(in_ff):
                regions = arrays_by_id.get(seq_id)
                if regions:
                    seq_ba = bytearray(seq_str, 'ascii')
                    for bed_start, bed_end in regions:
                        seq_ba[bed_start:bed_end] = b'N' * (bed_end - bed_start)
                    seq_str = seq_ba.decode('ascii')
                write_fasta_record(out_ff, header_full, seq_str)

        print(f"Written the genome without CRISPR arrays to file", file=sys.stderr)

    except Exception as e:
        print(f"ERROR processing {crispr_report}: {e}", file=sys.stderr)
        raise
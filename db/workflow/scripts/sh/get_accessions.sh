#!/usr/bin/env bash
set -uo pipefail

MERGED=$1
OUTDIR=$(dirname "$MERGED")

GENERA_FILE=${OUTDIR}/genera.txt
REFS_FILE=${OUTDIR}/reference_accessions.txt
ANNOT_FILE=${OUTDIR}/annotated_accessions.txt
OUTDIR=${OUTDIR}/genus
MAX_RETRIES=5
SLEEP_BETWEEN=1

mkdir -p "$OUTDIR"

# Get all bacteria's genera info
datasets summary taxonomy taxon 2 --rank genus --as-json-lines | dataformat tsv taxonomy --template tax-summary > "$GENERA_FILE"

# Write header
printf "accession\torganism_tax_id\torganism_name\tcheckm_completeness\tcheckm_contamination\n" > "$MERGED"
# Reads genera take tax_id and genus
tail -n +2 "$GENERA_FILE" | cut -f2,3 | while IFS=$'\t' read -r taxid genus_name; do

    # Skip empty tax_ids
    [ -z "$taxid" ] && continue

    # For each genus, the output goes to its specific file with its tax_id
    outfile="${OUTDIR}/${taxid}.txt"

    # Skip if the file already exists
    if [ -s "$outfile" ] && [ "$(head -n1 "$outfile" | awk -F'\t' '{print NF}')" -eq 7 ]; then
        continue
    fi

    success=0
    # Try to query the data a few times
    for attempt in $(seq 1 "$MAX_RETRIES"); do
        # Columns: 1 accession, 2 taxid, 3 name, 4 completeness, 5 contamination, 6 refseq category (returns all descendant species and strains of that tax_id, keep always reference genome or genomes with completeness > 90% and contamination < 5%, within the ones flagged as complete and annotated assemblies in NCBI)
        if datasets summary genome taxon "$taxid" --assembly-level complete --annotated --as-json-lines \
            | dataformat tsv genome --fields accession,organism-tax-id,organism-name,checkm-completeness,checkm-contamination,assminfo-refseq-category,annotinfo-name \
            | tail -n +2 \
            | awk -F'\t' '
                ($6 == "reference genome" || $6 == "representative genome") ||
                ($4 != "" && $5 != "" && $4 >= 90 && $5 < 5)
              ' \
            > "$outfile.tmp"; then
            mv "$outfile.tmp" "$outfile"
            success=1
            break
        else
            echo "$(date '+%F %T') taxid=$taxid ($genus_name) attempt=$attempt FAILED"
            rm -f "$outfile.tmp"
            sleep "$((attempt * 2))"
        fi
    done

    if [ "$success" -eq 0 ]; then
        echo "$(date '+%F %T') taxid=$taxid ($genus_name) GAVE UP after $MAX_RETRIES attempts"
    fi

    sleep "$SLEEP_BETWEEN"
done

# Merge first 5 columns only to get a list of raw samples
find "$OUTDIR" -name '*.txt' -type f -print0 | xargs -0 cat | cut -f1-5 >> "$MERGED"

# Find reference accession list (one per species)
find "$OUTDIR" -name '*.txt' -type f -print0 | xargs -0 cat \
    | awk -F'\t' '$6 == "reference genome" || $6 == "representative genome" {print $1}' \
    | sort -u > "$REFS_FILE"

# Keep track of which accessions have annotations
find "$OUTDIR" -name '*.txt' -type f -print0 | xargs -0 cat \
    | awk -F'\t' '$7 != "" {print $1}' \
    | sort -u > "$ANNOT_FILE"

echo "Done. Merged results in $MERGED"
echo "Reference/representative accessions: $(wc -l < "$REFS_FILE") in $REFS_FILE"
echo "Annotated accessions: $(wc -l < "$ANNOT_FILE") in $ANNOT_FILE"
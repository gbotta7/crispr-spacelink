#!/bin/bash
#SBATCH --job-name=run_crispr-spacelink
#SBATCH --ntasks=1  
#SBATCH --cpus-per-task=64
#SBATCH --mem-per-cpu=5G     
#SBATCH --time=200:00:00      
#SBATCH --output run_crispr-spacelink.log
#SBATCH --mail-type=END
#SBATCH --mail-user=gianfranco@ds.dfci.harvard.edu

source /homes2/gianfranco/miniforge3/etc/profile.d/conda.sh
conda activate panbac_pipeline

# mkdir -p /hlilab/gianfranco/crispr-spacelink/db/workflow/data
# mkdir -p /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download

# # Get accessions
# bash /hlilab/gianfranco/crispr-spacelink/db/workflow/scripts/sh/get_accessions.sh /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/raw_sample_list.txt &> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/get_accessions_NCBI.log

# # Process accessions
# bash /hlilab/gianfranco/crispr-spacelink/db/workflow/scripts/sh/process_accessions.sh /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/raw_sample_list.txt /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/cleaned_sample_list.txt &> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/process_accessions_NCBI.log

# # Subsample accessions
# python /hlilab/gianfranco/crispr-spacelink/db/workflow/scripts/py/filter_accessions.py \
#     --accessions-in /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/cleaned_sample_list.txt \
#     --accessions-out /hlilab/gianfranco/crispr-spacelink/db/workflow/config/sample_list.txt \
#     --reference-list /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/reference_accessions.txt \
#     --annotated-list /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/annotated_accessions.txt \
#     --min-occ 1 \
#     --max-occ 100 &> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/filter_accessions_NCBI.log

# # Download data in batches
# mkdir -p /hlilab/gianfranco/crispr-spacelink/db/workflow/data /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp &> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log

# cut -f1 /hlilab/gianfranco/crispr-spacelink/db/workflow/config/sample_list.txt > /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp/sample_list.txt
# split -l 10000 /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp/sample_list.txt /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp/batch_

# for batch_file in /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp/batch_*; do
#     batch_zip="${batch_file}.zip"
#     attempt=1
#     success=0

#     while [ $attempt -le 5 ]; do
#         echo "Batch $(basename $batch_file): attempt $attempt" >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log
#         if datasets download genome accession \
#             --inputfile "$batch_file" \
#             --dehydrated \
#             --include genome,gff3 \
#             --filename "$batch_zip" >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log 2>&1; then
#             success=1
#             break
#         else
#             echo "Attempt $attempt failed for $(basename $batch_file), retrying after backoff..." >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log
#             sleep $((attempt * 15))
#             attempt=$((attempt + 1))
#         fi
#     done

#     if [ $success -ne 1 ]; then
#         echo "ERROR: batch $(basename $batch_file) failed after 5 attempts, skipping." >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log
#         continue
#     fi

#     unzip -o "$batch_zip" -d /hlilab/gianfranco/crispr-spacelink/db/workflow/data >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log 2>&1
#     datasets rehydrate --gzip --directory /hlilab/gianfranco/crispr-spacelink/db/workflow/data >> /hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log 2>&1
#     rm -f "$batch_zip"
# done

# # Verify downloads and re-fetch corrupted/missing accessions
# DATA=/hlilab/gianfranco/crispr-spacelink/db/workflow/data
# LOG=/hlilab/gianfranco/crispr-spacelink/db/workflow/logs/download/download_NCBI.log
# BAD=$DATA/accessions/bad_accessions.txt
 
# find_bad() {
#     # Bad = no genome fna, no genomic.gff.gz, or any existing .gz fails `gzip -t`
#     : > "$BAD"
#     for acc_dir in "$DATA"/ncbi_dataset/data/GC[AF]_*/; do
#         [ -d "$acc_dir" ] || continue
#         acc=$(basename "$acc_dir")
#         if ! ls "$acc_dir"/*_genomic.fna.gz >/dev/null 2>&1 \
#            || [ ! -s "$acc_dir/genomic.gff.gz" ]; then
#             echo "$acc" >> "$BAD"; continue
#         fi
#         for f in "$acc_dir"/*.gz; do
#             if ! gzip -t "$f" 2>/dev/null; then
#                 echo "$acc" >> "$BAD"; break
#             fi
#         done
#     done
#     sort -u -o "$BAD" "$BAD"
# }
 
# for round in 1 2 3 4 5; do
#     find_bad
#     n=$(wc -l < "$BAD")
#     echo "Verification round $round: $n corrupted/missing accessions" >> "$LOG"
#     [ "$n" -eq 0 ] && break
 
#     # Remove bad directories so rehydrate cannot skip them, then re-download
#     while read -r acc; do
#         rm -rf "$DATA/ncbi_dataset/data/$acc"
#     done < "$BAD"
 
#     split -l 10000 "$BAD" "$DATA/accessions/tmp/redo_"
#     for batch_file in "$DATA"/accessions/tmp/redo_*; do
#         batch_zip="${batch_file}.zip"
#         if datasets download genome accession --inputfile "$batch_file" \
#               --dehydrated --include genome,gff3 --filename "$batch_zip" >> "$LOG" 2>&1; then
#             unzip -o "$batch_zip" -d "$DATA" >> "$LOG" 2>&1
#             datasets rehydrate --gzip --directory "$DATA" >> "$LOG" 2>&1
#             rm -f "$batch_zip"
#         fi
#         rm -f "$batch_file"
#     done
# done
 
# # Final check; drop anything still bad so Snakemake does not fail on it
# find_bad
# if [ -s "$BAD" ]; then
#     echo "WARNING: $(wc -l < "$BAD") accessions still bad after retries, removing them. See $BAD" | tee -a "$LOG"
#     # Remove leftover broken directories
#     while read -r acc; do
#         rm -rf "$DATA/ncbi_dataset/data/$acc"
#     done < "$BAD"
#     # Filter them out of the Snakemake sample list (matches on column 1 exactly)
#     CFG=/hlilab/gianfranco/crispr-spacelink/db/workflow/config/sample_list.txt
#     awk -F'\t' 'NR==FNR{bad[$1]; next} !($1 in bad)' "$BAD" "$CFG" > "${CFG}.tmp" && mv "${CFG}.tmp" "$CFG"
# fi

# rm -rf /hlilab/gianfranco/crispr-spacelink/db/workflow/data/accessions/tmp

# for acc_dir in /hlilab/gianfranco/crispr-spacelink/db/workflow/data/ncbi_dataset/data/GC[AF]_*/; do
#     acc=$(basename "$acc_dir")
#     fna=$(find "$acc_dir" -name "${acc}_*_genomic.fna.gz" ! -name '*_from_genomic.fna.gz' | head -n1) # cases where there are rna_from_genomic suffixed files
#     if [ -n "$fna" ]; then
#         mv "$fna" "$acc_dir/${acc}_genomic.fna.gz"
#     fi
#     rm -f "$acc_dir"/*_from_genomic.fna.gz
# done

# # Touch missing gff files
# cd /hlilab/gianfranco/crispr-spacelink/db/workflow/data/ncbi_dataset/data
# count=0
# for d in GCA_* GCF_*; do
#     if ! ls "$d"/genomic.gff.gz >/dev/null 2>&1; then
#         count=$((count+1))
#         : | gzip -n > "$d/genomic.gff.gz"
#     fi
# done
# echo "Total touched gff files: $count"
# cd -

# # Remove accessions that only contain lcl contigs
# DATA=/hlilab/gianfranco/crispr-spacelink/db/workflow/data
# CFG=/hlilab/gianfranco/crispr-spacelink/db/workflow/config/sample_list.txt
# LCL=$DATA/accessions/lcl_only_accessions.txt

# export DATA

# check_lcl_only() {
#     acc=$1
#     fna="$DATA/ncbi_dataset/data/$acc/${acc}_genomic.fna.gz"
#     if [ ! -s "$fna" ]; then
#         echo "WARNING: missing $fna" >&2
#         return 0
#     fi
#     if ! zcat "$fna" 2>/dev/null | awk '/^>/ && $0 !~ /^>lcl\|/ {found=1; exit} END{exit !found}'; then
#         echo "$acc"
#     fi
# }
# export -f check_lcl_only

# cp "$CFG" "${CFG%.txt}_before_lcl_filter.txt"

# cut -f1 "$CFG" \
#     | xargs -P 64 -n 1 bash -c 'check_lcl_only "$1"' _ \
#     | sort -u > "$LCL"

# echo "lcl-only accessions found: $(wc -l < "$LCL")"

# if [ -s "$LCL" ]; then
#     # Delete their data
#     while read -r acc; do
#         rm -rf "$DATA/ncbi_dataset/data/$acc"
#     done < "$LCL"

#     # Drop them from the Snakemake sample list (exact match on column 1)
#     awk -F'\t' 'NR==FNR{bad[$1]; next} !($1 in bad)' "$LCL" "$CFG" > "${CFG}.tmp" \
#         && mv "${CFG}.tmp" "$CFG"

#     echo "Removed from $CFG; remaining samples: $(wc -l < "$CFG")"
# fi

# Run pipeline
snakemake --unlock
snakemake --cores 64 --rerun-incomplete
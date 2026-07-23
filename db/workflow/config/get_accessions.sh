#!/usr/bin/env bash
set -euo pipefail

OUTDIR=/hlilab/gianfranco/panbacgraph/workflow/config
RAW=${OUTDIR}/raw_genome_summary.tsv
TAXIDS=${OUTDIR}/taxids.txt
FULL_LINEAGE=${OUTDIR}/full_lineage.tsv
SPECIES_MAP=${OUTDIR}/species_map.tsv
GENUS_MAP=${OUTDIR}/genus_map.tsv
TAXMAP=${OUTDIR}/taxid_map.tsv
ENV_TAXIDS=${OUTDIR}/env_sample_taxids.txt
FINAL=${OUTDIR}/sample_list.txt

mkdir -p "$OUTDIR"

# 1. Pull genome summary (accession, taxid, organism name)
datasets summary genome taxon 2 --assembly-level complete --annotated --as-json-lines \
  | dataformat tsv genome --fields accession,organism-tax-id,organism-name \
  | tail -n +2 \
  > "${RAW}.tmp"

# 1b. Collapse GCA/GCF pairs of the same underlying assembly, preferring GCF
awk -F'\t' -v OFS='\t' '
  {
    acc = $1
    key = acc
    sub(/^GC[AF]_/, "", key)          # numeric+version part, e.g. 000001405.15
    prefix = substr(acc, 1, 3)        # "GCA" or "GCF"

    if (!(key in seen)) {
      seen[key]   = prefix
      line[key]   = $0
    } else if (prefix == "GCF" && seen[key] == "GCA") {
      # upgrade a previously-seen GCA to its GCF counterpart
      seen[key] = prefix
      line[key] = $0
    }
    # if seen[key] is already GCF (or we already have a GCF and see a GCA), keep existing line
  }
  END {
    for (k in line) print line[k]
  }
' "${RAW}.tmp" | sort -u > "$RAW"

rm -f "${RAW}.tmp"

# 2. Distinct taxids
cut -f2 "$RAW" | sort -u > "$TAXIDS"

# 3. Full lineage per taxid (still useful for genuine "environmental samples" clades)
taxonkit lineage -i 1 "$TAXIDS" > "$FULL_LINEAGE"

# 4. Flag taxids under environmental-samples / unclassified nodes in the LINEAGE
awk -F'\t' '$2 ~ /environmental samples/ || $2 ~ /unclassified/ {print $1}' "$FULL_LINEAGE" \
  > "$ENV_TAXIDS"

# 5. Species name + species-level taxid, per original taxid
taxonkit reformat -i 2 -t -f "{s}" "$FULL_LINEAGE" | cut -f1,3,4 > "$SPECIES_MAP"
# SPECIES_MAP columns: original_taxid  species_name  species_taxid

# 6. Genus name + genus-level taxid (fallback for unresolved/sp./environmental taxa)
taxonkit reformat -i 2 -t -f "{g}" "$FULL_LINEAGE" | cut -f1,3,4 > "$GENUS_MAP"
# GENUS_MAP columns: original_taxid  genus_name  genus_taxid

# 7. Build the final map: accession, resolved_taxid, resolved_name, genus
awk -F'\t' -v OFS='\t' \
    -v flagfile="$ENV_TAXIDS" \
    -v genusfile="$GENUS_MAP" \
    -v speciesfile="$SPECIES_MAP" '
  FILENAME==flagfile    { flag[$1]=1; next }
  FILENAME==genusfile   { genus_name[$1]=$2; genus_taxid[$1]=$3; next }
  FILENAME==speciesfile { species_name[$1]=$2; species_taxid[$1]=$3; next }
  {
    accession=$1; taxid=$2; name=$3
    n = split(name, w, " ")

    # Skip taxids with no lineage info at all (taxonkit lineage returned blank)
    has_genus_info = (taxid in genus_name && genus_name[taxid] != "")
    if (!has_genus_info) {
      next
    }

    is_sp   = (name ~ /(^| )sp\.( |$)/)
    is_flag = (taxid in flag) || (name ~ /[Ee]nvironmental sample/) || (name ~ /[Uu]nclassified/) || is_sp

    out_genus = genus_name[taxid]

    if (is_flag) {
      out_taxid = (taxid in genus_taxid && genus_taxid[taxid] != "") ? genus_taxid[taxid] : taxid
      out_name  = out_genus" unclassified"
    } else if (taxid in species_taxid && species_taxid[taxid] != "") {
      out_taxid = species_taxid[taxid]
      out_name  = species_name[taxid]
    } else {
      out_taxid = taxid
      out_name  = (n >= 2) ? w[1]" "w[2] : name
    }

    print accession, out_taxid, out_name, out_genus
  }
' "$ENV_TAXIDS" "$GENUS_MAP" "$SPECIES_MAP" "$RAW" | sort -u > "$TAXMAP"

# 8. Write the final sample list: accession, species/genus taxid, resolved name, genus
sort -u "$TAXMAP" > "$FINAL"

echo "Wrote $(wc -l < "$FINAL") entries to $FINAL"
import pandas as pd
import argparse
import sys


def parse_args():
    parser = argparse.ArgumentParser(
        description="Filter and downsample accessions by species. Priority per species: "
                    "reference genomes, then annotated genomes, then non-annotated genomes."
    )
    parser.add_argument("--accessions-in", required=True,
                        help="Input TSV with columns: fname, tax_id, species, genus (no header)")
    parser.add_argument("--accessions-out", required=True,
                        help="Output TSV for filtered/downsampled accessions")
    parser.add_argument("--min-occ", type=int, required=True,
                        help="Minimum number of occurrences required to keep a species")
    parser.add_argument("--max-occ", type=int, required=True,
                        help="Maximum number of genomes to keep per species")
    parser.add_argument("--reference-list", default=None,
                        help="File with one accession per line (reference/representative genomes)")
    parser.add_argument("--annotated-list", default=None,
                        help="File with one accession per line (genomes with an annotation)")
    parser.add_argument("--seed", type=int, default=42)
    return parser.parse_args()


def acc_key(s):
    """GCF_000005845.2 / GCA_000005845.1 -> '000005845' (same assembly regardless of source/version)."""
    return s.astype(str).str.strip().str.extract(r"GC[AF]_(\d+)")[0]


def read_list_keys(path):
    return set(acc_key(pd.read_csv(path, header=None)[0]).dropna())


args = parse_args()
taxon_df = pd.read_csv(
    args.accessions_in, sep="\t", header=None,
    names=["fname", "tax_id", "species", "phylum", "genus"],
)

# Remove the word Candidatus and any square brackets
for col in ["species", "genus", "phylum"]:
    taxon_df[col] = (
        taxon_df[col]
        .str.replace("Candidatus", "", regex=False)
        .str.replace("[", "", regex=False)
        .str.replace("]", "", regex=False)
        .str.strip()
    )

# Collapse GCA/GCF copies of the same assembly, preferring RefSeq (GCF)
taxon_df["key"] = acc_key(taxon_df["fname"])
n_before = len(taxon_df)
taxon_df["is_gcf"] = taxon_df["fname"].str.startswith("GCF_")
taxon_df = (
    taxon_df.sort_values("is_gcf", ascending=False, kind="stable")
            .drop_duplicates("key", keep="first")
            .drop(columns="is_gcf")
)
print(f"Dedup GCA/GCF: {n_before} -> {len(taxon_df)} assemblies", file=sys.stderr)

# Flag reference/representative genomes
if args.reference_list:
    ref_keys = read_list_keys(args.reference_list)
    taxon_df["is_ref"] = taxon_df["key"].isin(ref_keys)
    n = int(taxon_df["is_ref"].sum())
    print(f"Reference list: {len(ref_keys)} assemblies, {n} matched in input", file=sys.stderr)
    if n == 0:
        print("WARNING: no reference accessions matched.", file=sys.stderr)
else:
    taxon_df["is_ref"] = False
    print("No --reference-list given; no references will be protected.", file=sys.stderr)

# Flag annotated genomes (if no list is given, treat all as annotated = no preference)
if args.annotated_list:
    annot_keys = read_list_keys(args.annotated_list)
    taxon_df["is_annot"] = taxon_df["key"].isin(annot_keys)
    n = int(taxon_df["is_annot"].sum())
    print(f"Annotated list: {len(annot_keys)} assemblies, {n} matched in input "
          f"({len(taxon_df) - n} not annotated)", file=sys.stderr)
    if n == 0:
        print("WARNING: no annotated accessions matched.", file=sys.stderr)
else:
    taxon_df["is_annot"] = True
    print("No --annotated-list given; annotation not considered.", file=sys.stderr)

# Keep only species with at least min_occ samples (counted before downsampling)
species_counts = taxon_df.groupby("species").size()
valid_species = species_counts[species_counts >= args.min_occ].index
taxon_df = taxon_df[taxon_df["species"].isin(valid_species)]


def cap_group(group, cap, seed):
    """Priority: all references, then annotated (random), then non-annotated (random)."""
    if len(group) <= cap:
        return group
    refs = group[group["is_ref"]]
    rest = group[~group["is_ref"]]
    n_fill = max(cap - len(refs), 0)

    annot = rest[rest["is_annot"]]
    non_annot = rest[~rest["is_annot"]]

    take_annot = annot.sample(n=min(n_fill, len(annot)), random_state=seed)
    n_left = n_fill - len(take_annot)
    take_non = non_annot.sample(n=min(n_left, len(non_annot)), random_state=seed)

    return pd.concat([refs, take_annot, take_non])


taxon_df = (
    taxon_df.groupby("species", group_keys=False)[taxon_df.columns]
    .apply(cap_group, cap=args.max_occ, seed=args.seed)
)

# Report
print(f"Kept {len(taxon_df)} genomes across {taxon_df['species'].nunique()} species "
      f"({int(taxon_df['is_ref'].sum())} references, "
      f"{int((~taxon_df['is_annot']).sum())} non-annotated filler)", file=sys.stderr)

out_df = taxon_df.drop(columns=["key"])
out_df["is_ref"] = out_df["is_ref"].astype(int)
out_df["is_annot"] = out_df["is_annot"].astype(int)
out_df.to_csv(args.accessions_out, sep="\t", header=False, index=False)
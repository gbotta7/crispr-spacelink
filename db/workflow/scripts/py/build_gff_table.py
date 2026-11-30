import csv
import gzip
import re
import sys
import pandas as pd
from pathlib import Path

sys.stdout = sys.stderr = open(snakemake.log[0], "w")

KEEP_TYPES = {
    "gene", "pseudogene", "mobile_genetic_element", "origin_of_replication",
}

PROPAGATE_TYPES = {"CDS", "ncRNA", "rRNA", "tRNA"}

BASE_BIN_SIZE = 10000

_NULL_LIKE = {"none", "na", "n/a", "null", ""}

# ---------------------------------------------------------------------------
# cas gene detection
#   * gene name: cas/cse/csy/csm/cmr/... followed by a digit (cas1, Cas9, csm3,
#     cse1, cpf1 ...) or the old letter names casA-casE
#   * product text: anything mentioning CRISPR (CRISPR-associated ..., type II
#     CRISPR RNA-guided endonuclease Cas9) or a Cas-style name (Cse1, Csy3 ...)
#   * anti-CRISPR proteins (AcrIIA4, ...) are explicitly excluded
# ---------------------------------------------------------------------------
_CAS_PREFIX = "cas|cse|csy|csm|cmr|csd|cst|csh|csb|csc|csf|csn|csa|csx|cmx|cpf|c2c"
_CAS_GENE = re.compile(rf"^({_CAS_PREFIX})\d|^cas[A-E]$", re.I)
_CAS_PROD = re.compile(r"CRISPR|\bC(as|se|sy|sm|mr|sd|st|sh|sb|sc|sf|sn|sa|sx|mx)\d", re.I)
_ANTI_CRISPR = re.compile(r"anti-?CRISPR|\bAcr(I|II|III|IV|V|VI)[A-Z]?\d", re.I)

# anti-CRISPR (Acr) proteins and their regulators (Aca1, Aca2, ...).
# Gene names need the type + subtype + number form (acrIIA4, acrIF1), so the
# unrelated efflux-pump genes acrA / acrB / acrR are not matched.
_ACR_GENE = re.compile(r"^acr(I|II|III|IV|V|VI)[A-Z]?\d|^aca\d", re.I)
_ACR_PROD = re.compile(r"anti-?CRISPR|\bAcr(I|II|III|IV|V|VI)[A-Z]?\d|\bAca\d", re.I)


def is_cas_name(gene, product) -> int:
    """1 if a gene name / product annotation looks like a cas gene, else 0."""
    if product and _ANTI_CRISPR.search(product):
        return 0
    if gene and _CAS_GENE.search(gene):
        return 1
    if product and _CAS_PROD.search(product):
        return 1
    return 0


def is_acr_name(gene, product) -> int:
    """1 if a gene name / product annotation looks like an anti-CRISPR gene, else 0."""
    if gene and _ACR_GENE.search(gene):
        return 1
    if product and _ACR_PROD.search(product):
        return 1
    return 0


def _clean_attr(value):
    if value is None:
        return None
    v = value.strip()
    return None if v.lower() in _NULL_LIKE else v

def load_contig_length(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_length"]))

def load_contig_id(contigmap_csv_path: str) -> dict[str, str]:
    df = pd.read_csv(contigmap_csv_path)
    return dict(zip(df["contig_name"], df["contig_id"]))

def compute_max_level(seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
    """Smallest level L such that base_bin * 2^L >= seq_length."""
    max_level = 0
    while base_bin * (2 ** max_level) < seq_length:
        max_level += 1
    return max_level


def get_bin_id(start: int, end: int, seq_length: int, base_bin: int = BASE_BIN_SIZE) -> int:
    """Hierarchical (UCSC-style) bin id for a 1-based inclusive [start, end] feature."""
    s = start - 1
    e = end
    max_level = compute_max_level(seq_length, base_bin)

    for level in range(max_level, -1, -1):
        bin_size = base_bin * (2 ** (max_level - level))
        start_bin = s // bin_size
        end_bin = (e - 1) // bin_size
        if start_bin == end_bin:
            offset = (2 ** level) - 1
            return offset + start_bin
    return 0  # unreachable: root always matches


def parse_attrs(attrs: str) -> dict:
    """Parse a GFF3 attributes column into a dict of key -> value."""
    parsed = {}
    for tag_val in attrs.split(";"):
        if "=" in tag_val:
            key, _, val = tag_val.partition("=")
            parsed[key.strip()] = val.strip()
    return parsed


def is_phage_product(product) -> bool:
    return product is not None and ("phage" in product.lower() or "capsid" in product.lower())


class IdTracker:
    """Keeps a name -> int-id mapping and hands out the next id without
    rescanning the whole dict every time (unlike max(d.values())+1)."""

    def __init__(self):
        self.ids: dict[str, int] = {}
        self._next = 0

    def get_or_create(self, name: str) -> int:
        if name not in self.ids:
            self.ids[name] = self._next
            self._next += 1
        return self.ids[name]

    def lookup(self, name):
        return self.ids.get(name) if name is not None else None


def parse_gff3(path: Path, genes: IdTracker, products: IdTracker):
    """Parse one GFF3 file. Returns the list of kept feature records.

    Raises on I/O or decompression errors -- caller is expected to catch
    per-file so one bad file doesn't kill a batch run.
    """
    opener = gzip.open(path, "rt") if path.suffix == ".gz" else open(path)
    records = []
    id_to_index: dict[str, int] = {}
    id_to_parent: dict[str, str] = {}

    with opener as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            if line.startswith(">"):
                break
            cols = line.split("\t")
            if len(cols) < 9:
                continue

            seqid, source, ftype, start, end, score, strand, phase, attrs = cols
            start_i, end_i = int(start), int(end)

            attr_dict = parse_attrs(attrs)
            product = _clean_attr(attr_dict.get("product")) or _clean_attr(attr_dict.get("Note")) or None
            gene = _clean_attr(attr_dict.get("gene")) or None
            feat_id = attr_dict.get("ID")
            parent = attr_dict.get("Parent")

            if feat_id is not None and parent is not None:
                # store only the first parent for chain-walking purposes;
                # multi-parent features are rare and handled below anyway
                id_to_parent[feat_id] = parent.split(",")[0]

            if ftype in PROPAGATE_TYPES and parent is not None:
                for pid in parent.split(","):
                    # walk up through non-kept intermediates (e.g. mRNA)
                    # until we find a kept ancestor or run out of chain
                    seen = set()
                    cur = pid
                    while cur is not None and cur not in seen:
                        seen.add(cur)
                        idx = id_to_index.get(cur)
                        if idx is not None:
                            if product is not None:
                                records[idx]["product_id"] = products.get_or_create(product)
                                if is_phage_product(product):
                                    records[idx]["is_phage"] = 1
                            # the CDS carries the product (and often the gene name);
                            # only CDS can mark a feature as cas, so RNA children
                            # can't trigger the broad "CRISPR" product pattern
                            if ftype == "CDS" and is_cas_name(gene, product):
                                records[idx]["is_cas"] = 1
                            if ftype == "CDS" and is_acr_name(gene, product):
                                records[idx]["is_acr"] = 1
                            break
                        cur = id_to_parent.get(cur)

            if gene is not None:
                genes.get_or_create(gene)
            if product is not None:
                products.get_or_create(product)

            if ftype not in KEEP_TYPES:
                continue

            records.append({
                "seqid": seqid,
                "type": ftype,
                "start": start_i,
                "end": end_i,
                "strand": strand,
                "gene_id": genes.lookup(gene),
                "product_id": products.lookup(product),
                "is_phage": int(is_phage_product(product)),
                # gene-level name; only gene/pseudogene features can be cas
                # (not mobile elements, whose Note text may mention CRISPR)
                "is_cas": int(ftype in ("gene", "pseudogene") and bool(is_cas_name(gene, product))),
                "is_acr": int(ftype in ("gene", "pseudogene") and bool(is_acr_name(gene, product))),
            })
            if feat_id is not None:
                id_to_index[feat_id] = len(records) - 1

    return records


def build_gff_table(gff3_files, contigmap_csv_path, gff_csv_path, genes_csv_path, products_csv_path):
    gff_fieldnames = [
        "contig_id", "bin_id", "feature_type", "start_pos", "end_pos",
        "strand", "gene_id", "product_id", "is_phage", "is_cas", "is_acr",
    ]

    seq_lengths = load_contig_length(contigmap_csv_path)
    contig_ids = load_contig_id(contigmap_csv_path)
    genes = IdTracker()
    products = IdTracker()

    with (
        open(gff_csv_path, "w", newline="") as gff_f):
        gff_writer = csv.writer(gff_f)
        gff_writer.writerow(gff_fieldnames)

        total = len(gff3_files)
        for i, gff3_file in enumerate(gff3_files, 1):
            path = Path(gff3_file)

            records = parse_gff3(path, genes, products)

            for rec in records:
                seq_len = seq_lengths.get(rec["seqid"])
                if seq_len is None:
                    print(f"WARNING: seqid {rec['seqid']!r} from {gff3_file} not found in contigmap; skipping feature", file=sys.stderr)
                    continue
                gff_writer.writerow([
                    contig_ids[rec["seqid"]],
                    get_bin_id(rec["start"], rec["end"], seq_len),
                    rec["type"],
                    rec["start"],
                    rec["end"],
                    rec["strand"],
                    rec["gene_id"],
                    rec["product_id"],
                    rec["is_phage"],
                    rec["is_cas"],
                    rec["is_acr"],
                ])

    with open(genes_csv_path, "w", newline="") as genes_f:
        w = csv.writer(genes_f)
        w.writerow(["gene_id", "gene"])
        for gene, gene_id in genes.ids.items():
            w.writerow([gene_id, gene])

    with open(products_csv_path, "w", newline="") as products_f:
        w = csv.writer(products_f)
        w.writerow(["product_id", "product"])
        for product, product_id in products.ids.items():
            w.writerow([product_id, product])


contigmap_csv_path = snakemake.input["contigmap_csv"]
gff_files = snakemake.input["anno_gff"]
gff_csv_path = snakemake.output["gff_csv"]
genes_csv_path = snakemake.output["genes_csv"]
products_csv_path = snakemake.output["products_csv"]

build_gff_table(
    gff_files,
    contigmap_csv_path,
    gff_csv_path,
    genes_csv_path,
    products_csv_path
)
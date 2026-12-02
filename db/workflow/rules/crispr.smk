sample_list = [l.split('\t')[0].strip() for l in open(config["sample_list_path"])]

# rule pilercr_detect_crispr_arrays:
#     input:
#         genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz")
#     output:
#         crispr_report = os.path.join(WORKDIR, "results/crispr/{sample}_genomic_report.txt")
#     log:
#         "logs/pilercr_crispr_array/{sample}.log"
#     shell:
#         """
#         tmpfile=$(mktemp /tmp/pilercr_XXXXXX.fna)
#         trap 'rm -f "$tmpfile"' EXIT
#         zcat {input.genome_fa} > "$tmpfile"
#         set +e
#         pilercr -in "$tmpfile" -out {output.crispr_report} 2> {log}
#         rc=$?
#         set -e
#         if [ $rc -ne 0 ]; then
#             if grep -q "Assertion failed" {log}; then
#                 echo "WARNING: pilercr crashed with internal assertion failure on {wildcards.sample} because CRISPR repeats are of different lengths; skipping and writing empty report." >> {log}
#             else
#                 echo "ERROR: pilercr failed on {wildcards.sample} for an unrecognized reason (exit code $rc)." >> {log}
#                 exit $rc
#             fi
#         fi
#         """

# rule pilercr_process_report:
#     input:
#         crispr_report = os.path.join(WORKDIR, "results/crispr/{sample}_genomic_report.txt"),
#         genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz")
#     output:
#         arrays = os.path.join(WORKDIR, "results/spacers/{sample}_arrays.bed"),
#         spacers = os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa"),
#         mask_genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_masked.fna.gz")
#     log:
#         "logs/pilercr_process_report/{sample}.log"
#     script:
#         "../scripts/py/parse_pilercr_report.py"


# rule filter_out_lcl_contigs:
#     input:
#         genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz"),
#     output:
#         genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_no_lcl.fna.gz")
#     log:
#         "logs/minced_crispr_array/clean_lcl_contigs/{sample}.log"
#     threads: 1
#     shell:
#         """
#         seqkit grep -j {threads} -v -r -p '^lcl\\|' {input.genome_fa} -o {output.genome_fa} 2> {log}
#         """

# rule prepare_minced_input_folder:
#     input:
#         genome_fa = expand(
#             os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_no_lcl.fna.gz"),
#             sample=sample_list
#             )
#     output:
#         minced_indir = temp(directory(os.path.join(WORKDIR, "data/minced_fna")))
#     threads: 30
#     shell:
#         """
#         mkdir -p {output.minced_indir};
#         printf '%s\n' {input.genome_fa} | xargs -P {threads} -I{{}} sh -c 's=$(basename "$1" _genomic_no_lcl.fna.gz); zcat "$1" > "$2/$s.fna"' _ {{}} {output.minced_indir}
#         """

# rule minced_detect_crispr_arrays:
#     input:
#         minced_indir = os.path.join(WORKDIR, "data/minced_fna")
#     output:
#         minced_outdir = directory(os.path.join(WORKDIR, "results/crispr/minced"))
#     log:
#         "logs/minced_crispr_array/panbac.log"
#     shell:
#         """
#         cctk minced -i {input.minced_indir} -o {output.minced_outdir} -m -p 2> {log};
#         """

# rule remove_fp_arrays:
#     input:
#         minced_outdir = os.path.join(WORKDIR, "results/crispr/minced"),
#         gff_dir= os.path.join(WORKDIR, "data/ncbi_dataset/data")
#     output:
#         filtered_arrays = os.path.join(WORKDIR, "results/filter_fp/CRISPR_summary_table_filtered.txt"),
#         removed_arrays = os.path.join(WORKDIR, "results/filter_fp/CRISPR_summary_table_removed.txt")
#     params:
#         max_cds_fraction = 0
#     log:
#         "logs/minced_crispr_array/filter_fp.log",
#     script:
#         "../scripts/py/clean_fp_arrays.py"

rule minced_process_report:
    input:
        filtered_arrays = os.path.join(WORKDIR, "results/filter_fp/CRISPR_summary_table_filtered.txt"),
        fa_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
    output:
        minced_proc = directory(os.path.join(WORKDIR, "results/spacers/minced"))
    threads:
        60
    log:
        "logs/minced_process_report/panbac.log"
    script:
        "../scripts/py/parse_minced_report.py"

# rule ropebwt3_build_bacterial_idx:
#     input:
#         minced_proc = os.path.join(WORKDIR, "results/spacers/minced"), # to be run after the minced_process_report rule
#         fa_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
#     output:
#         bwt_fmr = os.path.join(WORKDIR, "results/idx/panbac.fmr"),
#         bwt_fmd = os.path.join(WORKDIR, "results/idx/panbac.fmd"),
#         bwt_ssa = os.path.join(WORKDIR, "results/idx/panbac.fmd.ssa"),
#         bwt_len = os.path.join(WORKDIR, "results/idx/panbac.fmd.len.gz")
#     log:
#         "logs/idx/ropebwt3_bacterial_idx.log"
#     threads:
#         60
#     shell:
#         """
#         set -euo pipefail
#         find {input.fa_dir} -name '*_no_lcl_masked.fna.gz' -print0 | sort -z \
#           | xargs -0 zcat \
#           | ropebwt3 build -t{threads} -bo {output.bwt_fmr} - 2> {log}
#         ropebwt3 build -i {output.bwt_fmr} -do {output.bwt_fmd} 2>> {log}
#         ropebwt3 ssa -o {output.bwt_ssa} -s8 -t{threads} {output.bwt_fmd} 2>> {log}
#         find {input.fa_dir} -name '*_no_lcl_masked.fna.gz' -print0 | sort -z \
#           | xargs -0 zcat \
#           | seqtk comp | cut -f1,2 | gzip > {output.bwt_len} 2>> {log}
#         """

# rule concat_spacers:
#     input:
#         minced_proc = os.path.join(WORKDIR, "results/spacers/minced")
#     output:
#         all_spacers = os.path.join(WORKDIR, "results/idx/all_spacers.fa")
#     params:
#         samples = sample_list
#     log:
#         "logs/idx/concat_spacers.log"
#     script:
#         "../scripts/py/cat_sapcers.py"

# rule ropebwt3_bacterial_search:
#     input:
#         bwt_fmd = os.path.join(WORKDIR, "results/idx/panbac.fmd"),
#         all_spacers = os.path.join(WORKDIR, "results/idx/all_spacers.fa")
#     output:
#         all_interactions = os.path.join(WORKDIR, "results/interactions/all_spacers_hits.paf")
#     params:
#         max_hits = 80000
#     log:
#         "logs/search/ropebwt3_search_all.log"
#     threads:
#         64
#     shell:
#         """
#         ropebwt3 sw -e -N100 -p{params.max_hits} -t{threads} -m0 -y1 \
#             {input.bwt_fmd} {input.all_spacers} \
#             > {output.all_interactions} 2>> {log}
#         """

rule download_genomad_db:
    output:
        db_dir = directory(os.path.join(WORKDIR, "data/genomad_db"))
    log:
        "logs/download/download_genomad_db.log"
    shell:
        """
        mkdir -p {output.db_dir};
        genomad download-database {output.db_dir} 2> {log}
        """

rule concat_fa:
    input:
        fa_files = expand(
            os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_no_lcl.fna.gz"),
            sample=sample_list
        )
    output:
        fa_all = os.path.join(WORKDIR, "results/fa/all_bacteria.fa.gz")
    log:
        "logs/fa/concat_genomes.log"
    shell:
        """
        cat {input.fa_files} > {output.fa_all} 2> {log}
        """

rule detect_viruses:
    input:
        db_dir = os.path.join(WORKDIR, "data/genomad_db"),
        fa_all = os.path.join(WORKDIR, "results/fa/all_bacteria.fa.gz")
    output:
        genomad_dir = directory(os.path.join(WORKDIR, "results/viruses"))
    params:
        n_splits = 8
    threads: 60
    log:
        "logs/genomad_detect_viruses/detect_viruses.log"
    shell:
        """
        genomad end-to-end --cleanup --threads {threads} --splits {params.n_splits} {input.fa_all} {output.genomad_dir} {input.db_dir}/genomad_db &> {log}
        """

rule build_contigmap_table:
    input:
        minced_proc = os.path.join(WORKDIR, "results/spacers/minced"), # to be run after the minced_process_report rule
        fa_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
    output:
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv")
    log:
        "logs/db/contigmap_table.log"
    script:
        "../scripts/py/build_contigmap_table.py"

rule build_taxon_table:
    input:
        sample_file = config["sample_list_path"]
    output:
        taxon_csv = os.path.join(WORKDIR, "results/db/taxon_table.csv")
    log:
        "logs/db/taxon_table.log"
    script:
        "../scripts/py/build_taxon_table.py"

rule build_gff_table:
    input:
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv"),
        anno_gff = expand(
            os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/genomic.gff.gz"),
            sample=sample_list)
    output:
        gff_csv = os.path.join(WORKDIR, "results/db/gff_table.csv"),
        genes_csv = os.path.join(WORKDIR, "results/db/gene_table.csv"),
        products_csv = os.path.join(WORKDIR, "results/db/product_table.csv")
    log:
        "logs/db/gff_table.log"
    script:
        "../scripts/py/build_gff_table.py"

rule build_spacer_table:
    input:
        minced_proc = os.path.join(WORKDIR, "results/spacers/minced"),
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv"),
        gff_csv = os.path.join(WORKDIR, "results/db/gff_table.csv"),
        genes_csv = os.path.join(WORKDIR, "results/db/gene_table.csv"),
        products_csv = os.path.join(WORKDIR, "results/db/product_table.csv")
    output:
        spacerseq_csv = os.path.join(WORKDIR, "results/db/spacerseq_table.csv"),
        spacerinfo_csv = os.path.join(WORKDIR, "results/db/spacerinfo_table.csv"),
        repseq_csv = os.path.join(WORKDIR, "results/db/repseq_table.csv")
    log:
        "logs/db/spacers_table.log"
    script:
        "../scripts/py/build_spacers_table.py"

rule build_graph_table:
    input:
        all_interactions = os.path.join(WORKDIR, "results/interactions/all_spacers_hits.paf"),
        spacerseq_csv = os.path.join(WORKDIR, "results/db/spacerseq_table.csv"),
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv"),
        gff_csv = os.path.join(WORKDIR, "results/db/gff_table.csv")
    output:
        graph_csv = os.path.join(WORKDIR, "results/db/graph_table.csv")
    params:
        gff_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
    log:
        "logs/db/graph_table.log"
    script:
        "../scripts/py/build_graph_table.py"

rule build_db:
    input:
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv"),
        taxon_csv = os.path.join(WORKDIR, "results/db/taxon_table.csv"),
        gff_csv = os.path.join(WORKDIR, "results/db/gff_table.csv"),
        genes_csv = os.path.join(WORKDIR, "results/db/gene_table.csv"),
        products_csv = os.path.join(WORKDIR, "results/db/product_table.csv"),
        spacerseq_csv = os.path.join(WORKDIR, "results/db/spacerseq_table.csv"),
        spacerinfo_csv = os.path.join(WORKDIR, "results/db/spacerinfo_table.csv"),
        repseq_csv = os.path.join(WORKDIR, "results/db/repseq_table.csv"),
        graph_csv = os.path.join(WORKDIR, "results/db/graph_table.csv")
    output:
        db = os.path.join(WORKDIR, "results/db/crispr-spacelink.db")
    log:
        "logs/db/crispr-spacelink_db.log"
    script:
        "../scripts/py/build_db.py"


# rule print_clean_arrays:
#     input:
#         db = os.path.join(WORKDIR, "results/db/crispr-spacelink.db")
#     output:
#         bed_dir = directory(os.path.join(WORKDIR, "results/clean_arrays/bed_files"))
#     log:
#         "logs/arrays/print_clean_arrays.log"
#     script:
#         "../scripts/py/print_clean_arrays.py"


# rule subset_array_fasta:
#     input:
#         fa_dir  = os.path.join(WORKDIR, "data/ncbi_dataset/data"),
#         bed_dir = os.path.join(WORKDIR, "results/clean_arrays/bed_files")
#     output:
#         fa_dir = directory(os.path.join(WORKDIR, "results/clean_arrays/fa_files"))
#     log:
#         "logs/arrays/subset_array_fasta.log"
#     threads: 30
#     shell:
#         r"""
#         mkdir -p {output.fa_dir}

#         find {input.fa_dir} -mindepth 1 -maxdepth 1 -type d -exec basename {{}} \; \
#         | xargs -P {threads} -I @ bash -c '
#             set -euo pipefail
#             sample=@
#             bed={input.bed_dir}/$sample.bed
#             fa={input.fa_dir}/$sample/"$sample"_genomic_no_lcl.fna.gz
#             out={output.fa_dir}/"$sample"_genomic_no_lcl_arrays.fna.gz

#             if [ -s "$bed" ]; then
#                 seqkit subseq --bed "$bed" "$fa" | gzip > "$out"
#             else
#                 : | gzip > "$out"
#             fi
#         ' 2> {log}
#         """







# rule download_viral_seq:
#     output:
#         viral_fa = os.path.join(WORKDIR, "data/viral_db/Cus_VR/IMG_VR_2022-12-19_7.1/IMGVR_all_nucleotides-high_confidence.fna.gz")
#     params:
#         download_folder = os.path.join(WORKDIR, "data/viral_db")
#     shell:
#         r"""
#         mkdir -p {params.download_folder} && cd {params.download_folder};
#         curl \
#             --cookie "jgi_session=/api/sessions/b34df9e310d4186bafd55317a5919e8f" \
#             -H "Content-Type: application/json" \
#             -d '{"ids":{"Custom_MPI-IMG_VR":{"file_ids":["63a22c8a3b5d0133c73fb0a0"],"top_hit":"5b9aa58c46d1e63f764d4544"}},"api_version":"2","include_private_data":1}' \
#             https://files-download.jgi.doe.gov/filedownload/;
#         unzip download.*.zip -d .
#         """


# rule ropebwt3_build_viral_idx:
#     input:
#         viral_fa = os.path.join(WORKDIR, "data/viral_db/Cus_VR/IMG_VR_2022-12-19_7.1/IMGVR_all_nucleotides-high_confidence.fna.gz")
#     output:
#         bwt_fmr = os.path.join(WORKDIR, "results/idx/panvir.fmr"),
#         bwt_fmd = os.path.join(WORKDIR, "results/idx/panvir.fmd"),
#         bwt_ssa = os.path.join(WORKDIR, "results/idx/panvir.fmd.ssa"),
#         bwt_len = os.path.join(WORKDIR, "results/idx/panvir.fmd.len.gz")
#     log:
#         "logs/ropebwt3_viral_idx.log"
#     threads:
#         24
#     conda:
#         "../envs/standalone/ropebwt3.yaml"
#     shell:
#         """
#         zcat {input.viral_fa} | ropebwt3 build -t{threads} -bo {output.bwt_fmr} - 2> {log};
#         ropebwt3 build -i {output.bwt_fmr} -do {output.bwt_fmd} 2>> {log};
#         ropebwt3 ssa -o {output.bwt_ssa} -s8 -t{threads} {output.bwt_fmd} 2>> {log};
#         zcat {input.viral_fa} | seqtk comp | cut -f1,2 | gzip > {output.bwt_len} 2>> {log}
#         """

# rule build_blast_viral_idx:
#     input:
#         viral_fa = os.path.join(WORKDIR, "data_old/viral_db/Cus_VR/IMG_VR_2022-12-19_7.1/IMGVR_all_nucleotides-high_confidence.fna.gz")
#     output:
#         blast_db = directory(os.path.join(WORKDIR, "results/idx/panvir"))
#     params:
#         blast_prefix = directory(os.path.join(WORKDIR, "results/idx/panvir/panvir"))
#     log:
#         "logs/blast_viral_idx.log"
#     conda:
#         "../envs/standalone/blast.yaml"
#     shell:
#         """
#         mkdir -p {output.blast_db};
#         gunzip -c {input.viral_fa} | makeblastdb -in - -dbtype nucl -out {params.blast_prefix} -title "viral_idx" 2> {log}
#         """

# rule blast_search:
#     input:
#         spacers = os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa"),
#         blast_db = os.path.join(WORKDIR, "results/idx/panvir")
#     output:
#         viral_hits = os.path.join(WORKDIR, "results/blast/{sample}_spacers_viral_hits.sam"),
#     threads:
#         1
#     log:
#         "logs/blast_search/{sample}.log"
#     shell:
#         """
#         blastn -query {input.spacers} -db {input.blast_db} -out {output.viral_hits} -outfmt 17 -num_threads {threads} 2> {log}
#         """


# # Find spacer-spacer hits
# rule ropebwt3_build_array_idx:
#     input:
#         fa_dir = os.path.join(WORKDIR, "results/clean_arrays/fa_files")
#     output:
#         bwt_fmr = os.path.join(WORKDIR, "results/idx/arrays.fmr"),
#         bwt_fmd = os.path.join(WORKDIR, "results/idx/arrays.fmd"),
#         bwt_ssa = os.path.join(WORKDIR, "results/idx/arrays.fmd.ssa"),
#         bwt_len = os.path.join(WORKDIR, "results/idx/arrays.fmd.len.gz")
#     log:
#         "logs/idx/ropebwt3_arrays_idx.log"
#     threads: 30
#     shell:
#         """
#         set -euo pipefail
#         find {input.fa_dir} -name '*_no_lcl_arrays.fna.gz' -print0 | sort -z \
#           | xargs -0 zcat \
#           | ropebwt3 build -t{threads} -bo {output.bwt_fmr} - 2> {log}
#         ropebwt3 build -i {output.bwt_fmr} -do {output.bwt_fmd} 2>> {log}
#         ropebwt3 ssa -o {output.bwt_ssa} -s8 -t{threads} {output.bwt_fmd} 2>> {log}
#         find {input.fa_dir} -name '*_no_lcl_arrays.fna.gz' -print0 | sort -z \
#           | xargs -0 zcat \
#           | seqtk comp | cut -f1,2 | gzip > {output.bwt_len} 2>> {log}
#         """

# rule ropebwt3_array_search:
#     input:
#         bwt_fmd = os.path.join(WORKDIR, "results/idx/arrays.fmd"),
#         all_spacers = os.path.join(WORKDIR, "results/idx/all_spacers.fa")
#     output:
#         all_interactions = os.path.join(WORKDIR, "results/interactions/spacers2spacers_hits.paf")
#     params:
#         max_hits = 80000
#     log:
#         "logs/search/ropebwt3_search_arrays.log"
#     threads: 30
#     shell:
#         """
#         ropebwt3 sw -e -N100 -p{params.max_hits} -t{threads} -m0 -y1 \
#             {input.bwt_fmd} {input.all_spacers} \
#             > {output.all_interactions} 2>> {log}
#         """
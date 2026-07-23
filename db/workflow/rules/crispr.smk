import os

WORKDIR = "/hlilab/gianfranco/panbacgraph"
configfile: os.path.join(WORKDIR, "workflow/config/config.yaml")

with open(config["sample_list"]) as f:
    sample_list = [l.strip().split("\t")[0] for l in f if l.strip()]

# rule download_dataset:
#     output:
#         asm_zip = temp(os.path.join(WORKDIR, "data/panbac_asm.zip")),
#         genomes_fa = expand(
#             os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz"),
#             sample=sample_list),
#         anno_gff = expand(
#             os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/genomic.gff.gz"),
#             sample=sample_list),
#         accession_list = temp(os.path.join(WORKDIR, "workflow/config/accession_list.txt"))
#     params:
#         genomes_dir = os.path.join(WORKDIR, "data"),
#         accessions = sample_list
#     log:
#         "logs/download_NCBI.log"
#     conda:
#         "../envs/standalone/ncbi.yaml"
#     shell:
#         """
#         rm -rf {params.genomes_dir};
#         mkdir -p {params.genomes_dir};
#         printf '%s\n' {params.accessions} > {output.accession_list};
#         datasets download genome accession \
#             --inputfile {output.accession_list} \
#             --dehydrated \
#             --annotated \
#             --assembly-level complete \
#             --include genome,gff3 \
#             --filename {output.asm_zip} &> {log}
#         unzip {output.asm_zip} -d {params.genomes_dir} &> {log};
#         datasets rehydrate --gzip --directory {params.genomes_dir} &> {log};
#         for acc_dir in {params.genomes_dir}/ncbi_dataset/data/*/; do
#             acc=$(basename "$acc_dir")
#             fna=$(find "$acc_dir" -name "${{acc}}_*_genomic.fna.gz" | head -n1)
#             if [ -n "$fna" ]; then
#                 mv "$fna" "$acc_dir/${{acc}}_genomic.fna.gz"
#             fi
#         done
#         """

        
rule pilercr_detect_crispr_arrays:
    input:
        genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz")
    output:
        crispr_report = os.path.join(WORKDIR, "results/crispr/{sample}_genomic_report.txt")
    log:
        "logs/pilercr_crispr_array/{sample}.log"
    conda:
        "../envs/standalone/pilercr.yaml"
    shell:
        """
        tmpfile=$(mktemp /tmp/pilercr_XXXXXX.fna)
        trap 'rm -f "$tmpfile"' EXIT

        zcat {input.genome_fa} > "$tmpfile"

        set +e
        pilercr -in "$tmpfile" -out {output.crispr_report} 2> {log}
        rc=$?
        set -e

        if [ $rc -ne 0 ]; then
            if grep -q "Assertion failed" {log}; then
                echo "WARNING: pilercr crashed with internal assertion failure on {wildcards.sample} because CRISPR repeats are of different lengths; skipping and writing empty report." >> {log}
            else
                echo "ERROR: pilercr failed on {wildcards.sample} for an unrecognized reason (exit code $rc)." >> {log}
                exit $rc
            fi
        fi
        """

rule pilercr_process_report:
    input:
        crispr_report = os.path.join(WORKDIR, "results/crispr/{sample}_genomic_report.txt"),
        genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic.fna.gz")
    output:
        arrays = os.path.join(WORKDIR, "results/spacers/{sample}_arrays.bed"),
        spacers = os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa"),
        mask_genome_fa = os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_masked.fna.gz")
    log:
        "logs/pilercr_process_report/{sample}.log"
    conda:
        "../envs/py/biopython.yaml"
    script:
        "../scripts/py/parse_pilercr_report.py"


rule ropebwt3_build_bacterial_idx:
    input:
        mask_genome_fa = expand(
            os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_masked.fna.gz"),
            sample = sample_list)
    output:
        bwt_fmr = os.path.join(WORKDIR, "results/idx/panbac.fmr"),
        bwt_fmd = os.path.join(WORKDIR, "results/idx/panbac.fmd"),
        bwt_ssa = os.path.join(WORKDIR, "results/idx/panbac.fmd.ssa"),
        bwt_len = os.path.join(WORKDIR, "results/idx/panbac.fmd.len.gz")
    log:
        "logs/ropebwt3_bacterial_idx.log"
    threads:
        24
    conda:
        "../envs/standalone/ropebwt3.yaml"
    shell:
        """
        printf '%s\n' {input.mask_genome_fa} | xargs zcat | \
        ropebwt3 build -t{threads} -bo {output.bwt_fmr} - 2> {log};
        ropebwt3 build -i {output.bwt_fmr} -do {output.bwt_fmd} 2>> {log};
        ropebwt3 ssa -o {output.bwt_ssa} -s8 -t{threads} {output.bwt_fmd} 2>> {log};
        printf '%s\n' {input.mask_genome_fa} | xargs zcat | seqtk comp | cut -f1,2 | gzip > {output.bwt_len} 2>> {log}
        """

rule ropebwt3_search:
    input:
        bwt_fmd = os.path.join(WORKDIR, "results/idx/panbac.fmd"),
        spacers = os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa")
    output:
        interactions = os.path.join(WORKDIR, "results/interactions/{sample}_spacers_hits.paf")
    log:
        "logs/ropebwt3_search/{sample}.log"
    threads:
        2
    conda:
        "../envs/standalone/ropebwt3.yaml"
    shell:
        """
        if [ -s {input.spacers} ]; then
            ropebwt3 sw -e -N100 -p100 -b -t{threads} -m0 -y1 \
                {input.bwt_fmd} {input.spacers} \
                > {output.interactions} 2>> {log}
        else
            touch {output.interactions}
            echo "No spacers found, skipping ropebwt3." >> {log}
        fi
        """

rule build_contigmap_table:
    input:
        genome_fa = expand(
            os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/{sample}_genomic_masked.fna.gz"),
            sample=sample_list)
    output:
        contigmap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv")
    log:
        "logs/db/contigmap_table.log"
    script:
        "../scripts/py/build_contigmap_table.py"

rule build_taxon_table:
    input:
        sample_file = config["sample_list"]
    output:
        taxon_csv = os.path.join(WORKDIR, "results/db/taxon_table.csv")
    log:
        "logs/db/taxon_table.log"
    script:
        "../scripts/py/build_taxon_table.py"

rule build_gff_table:
    input:
        anno_gff = expand(
            os.path.join(WORKDIR, "data/ncbi_dataset/data/{sample}/genomic.gff.gz"),
            sample=sample_list)
    output:
        gff_csv = os.path.join(WORKDIR, "results/db/gff_table.csv")
    log:
        "logs/db/gff_table.log"
    script:
        "../scripts/py/build_gff_table.py"

rule build_spacer_table:
    input:
        spacers = expand(
            os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa"),
            sample=sample_list),
    output:
        spacers_csv = os.path.join(WORKDIR, "results/db/spacers_table.csv")
    log:
        "logs/db/spacers_table.log"
    script:
        "../scripts/py/build_spacers_table.py"

rule build_graph_table:
    input:
        interactions = expand(
            os.path.join(WORKDIR, "results/interactions/{sample}_spacers_hits.paf"),
            sample=sample_list),
        spacers_csv = os.path.join(WORKDIR, "results/db/spacers_table.csv"),
        chrommap_csv = os.path.join(WORKDIR, "results/db/contigmap_table.csv")
    output:
        graph_csv = os.path.join(WORKDIR, "results/db/panbacgraph_table.csv")
    params:
        gff_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
    log:
        "logs/db/panbacgraph_table.log"
    conda:
        "../envs/py/networkx.yaml"
    script:
        "../scripts/py/build_graph_table.py"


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

rule build_blast_viral_idx:
    input:
        viral_fa = os.path.join(WORKDIR, "data_old/viral_db/Cus_VR/IMG_VR_2022-12-19_7.1/IMGVR_all_nucleotides-high_confidence.fna.gz")
    output:
        blast_db = directory(os.path.join(WORKDIR, "results/idx/panvir"))
    params:
        blast_prefix = directory(os.path.join(WORKDIR, "results/idx/panvir/panvir"))
    log:
        "logs/blast_viral_idx.log"
    conda:
        "../envs/standalone/blast.yaml"
    shell:
        """
        mkdir -p {output.blast_db};
        gunzip -c {input.viral_fa} | makeblastdb -in - -dbtype nucl -out {params.blast_prefix} -title "viral_idx" 2> {log}
        """

rule blast_search:
    input:
        spacers = os.path.join(WORKDIR, "results/spacers/{sample}_spacers.fa"),
        blast_db = os.path.join(WORKDIR, "results/idx/panvir")
    output:
        viral_hits = os.path.join(WORKDIR, "results/blast/{sample}_spacers_viral_hits.sam"),
    threads:
        1
    log:
        "logs/blast_search/{sample}.log"
    shell:
        """
        blastn -query {input.spacers} -db {input.blast_db} -out {output.viral_hits} -outfmt 17 -num_threads {threads} 2> {log}
        """
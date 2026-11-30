# rule qc_compute_N50:
#     input:
#         fa_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
#     output:
#         n50 = os.path.join(WORKDIR, "results/qc/N50.txt")
#     log:
#         "logs/qc/N50.log"
#     threads: 64
#     shell:
#         r"""
#         find {input.fa_dir} -mindepth 2 -name '*_genomic.fna.gz' -print0 \
#           | xargs -0 seqkit stats -a -T -j {threads} 2> {log} \
#           | awk -F'\t' '
#               BEGIN {{print "sample\tN50"}}
#               $1!="file" {{n=split($1,p,"/"); print p[n-1]"\t"$13}}
#             ' > {output.n50}
#         """

rule compute_ANI_arrays:
    input:
        fa_dir = os.path.join(WORKDIR, "results/clean_arrays/fa_files")
    output:
        query_list = temp(os.path.join(WORKDIR, "config/query_list_arrays.txt")),
        ani = os.path.join(WORKDIR, "results/stats/ANI_arrays.txt")
    log:
        "logs/stats/compute_ANI.log"
    threads: 64
    shell:
        """
        find {input.fa_dir} -name "*_genomic_no_lcl_arrays.fna.gz" > {output.query_list}
        skani triangle -l {output.query_list} -E -t {threads} -o {output.ani} 2> {log}
        """

rule compute_ANI_genomes:
    input:
        fa_dir = os.path.join(WORKDIR, "data/ncbi_dataset/data")
    output:
        query_list = temp(os.path.join(WORKDIR, "config/query_list_genomes.txt")),
        ani = os.path.join(WORKDIR, "results/stats/ANI_genomes.txt")
    log:
        "logs/stats/compute_ANI.log"
    threads: 64
    shell:
        """
        find {input.fa_dir} -name "*_genomic_no_lcl_arrays.fna.gz" > {output.query_list}
        skani triangle -l {output.query_list} -E -t {threads} -o {output.ani} 2> {log}
        """

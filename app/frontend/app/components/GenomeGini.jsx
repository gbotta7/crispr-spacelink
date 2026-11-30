"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api.js";
import * as genomeCache from "../../lib/genomeCache.js";

/**
 * The Gini index of the genome on display: how evenly its spacer hits are
 * spread along it, over all of its contigs together. 0 means the hits are
 * spread perfectly evenly; the nearer to 1, the more they are concentrated in
 * a few places. (Computed on the server, see stats.compute_genome_gini.)
 *
 * Plain text for the genome browser's toolbar. It describes the whole genome,
 * not the contig that is open. A genome with no hits has no Gini (it is
 * undefined, not 0), shown as a dash. Kept in the genome cache, so coming back
 * to the page shows it at once. Details are in the tooltip.
 */
export default function GenomeGini({ fname }) {
  const [data, setData] = useState(() => (fname ? genomeCache.peekGini(fname) : undefined));
  const [status, setStatus] = useState(() => (!fname ? "idle" : genomeCache.peekGini(fname) ? "ready" : "idle")); // idle | loading | ready | error

  useEffect(() => {
    if (!fname) {
      setData(undefined);
      setStatus("idle");
      return;
    }
    const stored = genomeCache.peekGini(fname);
    if (stored) {
      setData(stored);
      setStatus("ready");
      return;
    }
    let cancelled = false;
    setData(undefined);
    setStatus("loading");
    genomeCache
      .loadGini(fname, () => api.getGenomeGini(fname))
      .then((value) => {
        if (cancelled) return;
        setData(value);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [fname]);

  let value = "—";
  let title = "Gini index of the spacer hits along this genome: 0 = spread evenly, towards 1 = concentrated in few places.";
  if (status === "loading") {
    value = "…";
  } else if (status === "error") {
    value = "n/a";
    title = "The Gini index could not be computed for this genome.";
  } else if (status === "ready" && data) {
    if (data.gini == null) {
      title = "This genome has no spacer hits, so its Gini index is undefined.";
    } else {
      value = data.gini.toFixed(3);
      title =
        `Gini index of the spacer hits along this genome (0 = spread evenly, towards 1 = concentrated in few places). ` +
        `${data.n_hits.toLocaleString("en-US")} hits over ${data.n_bins.toLocaleString("en-US")} bins of ` +
        `${(data.bin_size / 1000).toLocaleString("en-US")} kb across ${data.n_contigs.toLocaleString("en-US")} ` +
        `${data.n_contigs === 1 ? "contig" : "contigs"}, the whole genome (empty bins are counted).`;
    }
  }

  // The outer slot takes all the free space between "Whole contig" and the
  // info text on the toolbar's right and centres the text in it, which puts the
  // Gini halfway between the two. The tooltip is on the text only, not on the
  // whole stretch of empty space around it.
  return (
    <span className="igv-gini-slot">
      <span className="igv-gini" title={title} aria-live="polite">
        Gini index <b className="igv-gini-value">{value}</b>
      </span>
    </span>
  );
}

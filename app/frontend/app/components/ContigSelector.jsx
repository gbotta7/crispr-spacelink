"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import * as genomeCache from "../../lib/genomeCache.js";

function formatLength(bp) {
  if (bp >= 1_000_000) return `${(bp / 1_000_000).toFixed(2)} Mb`;
  if (bp >= 1_000) return `${(bp / 1_000).toFixed(1)} kb`;
  return `${bp} bp`;
}

/**
 * A dropdown (IGV's "chromosome" box) listing the contigs filed under
 * `fname`, for picking which single contig the genome browser displays. Hits/features are
 * scoped to one contig at a time (see routers/genomes.py), so a
 * multi-contig genome needs an explicit way to switch between them
 * rather than everything being silently pooled onto one axis.
 *
 * Auto-selects the first contig whenever the available contig list
 * changes (i.e. whenever `fname` changes) if nothing valid is already
 * selected, so callers don't have to special-case "no contig chosen yet".
 */
export default function ContigSelector({ fname, value, onChange }) {
  // A genome's contig list is fetched once and kept (see lib/genomeCache.js),
  // so coming back to the page shows the dropdown filled in at once.
  const cachedAtMount = fname ? genomeCache.peekContigs(fname) : undefined;
  const [contigs, setContigs] = useState(() => (cachedAtMount ? cachedAtMount.contigs || [] : []));
  const [status, setStatus] = useState(() =>
    !fname ? "idle" : cachedAtMount ? ((cachedAtMount.contigs || []).length > 0 ? "ready" : "empty") : "idle"
  ); // idle | loading | ready | empty | error
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!fname) {
      setContigs([]);
      setStatus("idle");
      return;
    }
    let cancelled = false;
    const apply = (data) => {
      const list = data.contigs || [];
      setContigs(list);
      setStatus(list.length > 0 ? "ready" : "empty");
      if (list.length > 0 && !list.some((c) => c.contig_id === value)) {
        onChange?.(list[0].contig_id);
      }
    };
    const stored = genomeCache.peekContigs(fname);
    if (stored) {
      apply(stored);
      return;
    }
    setStatus("loading");
    setError(null);
    (async () => {
      try {
        const data = await genomeCache.loadContigs(fname, () => api.getGenomeContigs(fname));
        if (!cancelled) apply(data);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : "Failed to load contig list.");
          setStatus("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fname]);

  if (status === "error") return <div className="error-banner">{error}</div>;

  // Always rendered (disabled until there is a genome), so the toolbar
  // doesn't jump around as a genome is picked and its contigs load.
  const placeholder =
    status === "idle" ? "Select a genome first" : status === "loading" ? "Loading contigs…" : "No contigs found";

  return (
    <div className="igv-contig">
      <label className="genome-selector-label" htmlFor="contig-select">
        Contig
      </label>
      <select
        id="contig-select"
        className="select-input"
        value={status === "ready" && value != null ? value : ""}
        disabled={status !== "ready"}
        onChange={(e) => onChange?.(Number(e.target.value))}
      >
        {status !== "ready" && <option value="">{placeholder}</option>}
        {contigs.map((c) => (
          <option key={c.contig_id} value={c.contig_id}>
            {c.contig_name} · {formatLength(c.contig_length)}
            {c.is_plasmid ? " (plasmid)" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

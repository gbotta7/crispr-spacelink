"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as genomeCache from "../../lib/genomeCache.js";
import GenomeSelector from "../components/GenomeSelector.jsx";
import ContigSelector from "../components/ContigSelector.jsx";
import GenomeBrowser from "../components/GenomeBrowser.jsx";

// Which genome and contig are on display lives in the genome cache
// (lib/genomeCache.js), a module that outlives the page: going to another page
// and coming back through the tab finds the browser exactly as it was left,
// tracks and zoom window included. The address (/genome?fname=...&contig=...)
// mirrors it so it can be shared or bookmarked.
//
// Starting over happens in one situation only: when the page is REFRESHED. A
// refresh gives the initial page, the empty browser, whatever the address
// says, and tidies the address back to a plain /genome. Opening an address any
// other way (a link, a bookmark, a new tab) still brings back what it names.

// Was this document loaded by a refresh (reload button, F5)?
function openedByReload() {
  try {
    return performance.getEntriesByType("navigation")[0]?.type === "reload";
  } catch {
    return false;
  }
}

// The selection to start from. Decided once per page load, and safe to call
// again (React may run an initialiser twice in development).
function startingSelection(searchParams) {
  if (!genomeCache.start.decided) {
    genomeCache.start.decided = true;
    const fname = searchParams.get("fname");
    if (fname && !openedByReload()) {
      genomeCache.ui.species = searchParams.get("species") || "";
      genomeCache.ui.fname = fname;
      const fromUrl = searchParams.get("contig");
      genomeCache.ui.contigId = fromUrl ? Number(fromUrl) : null;
    }
  }
  return {
    genome: { species: genomeCache.ui.species, fname: genomeCache.ui.fname },
    contigId: genomeCache.ui.contigId,
  };
}

function addressFor(genome, contigId) {
  const params = new URLSearchParams();
  if (genome?.fname) {
    params.set("fname", genome.fname);
    if (genome.species) params.set("species", genome.species);
    if (contigId) params.set("contig", String(contigId));
  }
  const qs = params.toString();
  return qs ? `/genome?${qs}` : "/genome";
}

function GenomeView() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const start = useRef(null);
  if (start.current === null) start.current = startingSelection(searchParams);
  const [genome, setGenomeState] = useState(start.current.genome);
  const [contigId, setContigIdState] = useState(start.current.contigId);

  const updateUrl = useCallback(
    (nextGenome, nextContigId) => {
      router.replace(addressFor(nextGenome, nextContigId), { scroll: false });
    },
    [router]
  );

  const setGenome = useCallback(
    (next) => {
      setGenomeState(next);
      // contig_id is unique across the whole dataset, so a contig picked for
      // the previous genome can't belong to this one: drop it right away
      // rather than letting the browser request a mismatched pair.
      setContigIdState(null);
      genomeCache.ui.species = next.species;
      genomeCache.ui.fname = next.fname;
      genomeCache.ui.contigId = null;
      updateUrl(next, null);
    },
    [updateUrl]
  );

  const setContigId = useCallback(
    (next) => {
      setContigIdState(next);
      genomeCache.ui.contigId = next;
      updateUrl(genome, next);
    },
    [genome, updateUrl]
  );

  // On arrival, make the address say what is on display: a plain /genome when
  // nothing is, which is also what tidies it after a refresh.
  useEffect(() => {
    genomeCache.ui.species = genome.species;
    genomeCache.ui.fname = genome.fname;
    genomeCache.ui.contigId = contigId;
    const wanted = addressFor(genome, contigId);
    if (window.location.pathname + window.location.search !== wanted) updateUrl(genome, contigId);
    // Only on arrival: later changes go through setGenome / setContigId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="panel">
      <div className="panel-eyebrow">Genome browser</div>
      <div className="igv-picker">
        <GenomeSelector onSelect={setGenome} initial={genome} />
        <ContigSelector fname={genome.fname} value={contigId} onChange={setContigId} />
      </div>
      <GenomeBrowser fname={genome.fname} contigId={contigId} />
    </section>
  );
}

export default function GenomePage() {
  // useSearchParams needs a Suspense boundary for the page to be built statically.
  return (
    <Suspense fallback={null}>
      <GenomeView />
    </Suspense>
  );
}

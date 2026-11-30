"use client";

import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import * as genomeCache from "../../lib/genomeCache.js";
import Combobox from "./Combobox.jsx";

export default function GenomeSelector({ onSelect, initial }) {
  // The list of every genome is fetched once and kept (see lib/genomeCache.js),
  // so coming back to the page shows the pickers filled in at once.
  const cachedList = genomeCache.peekGenomes();
  const [speciesList, setSpeciesList] = useState(() => (cachedList ? cachedList.species || [] : [])); // [{species, filenames: []}]
  const [status, setStatus] = useState(cachedList ? "ready" : "loading"); // loading | ready | error
  const [error, setError] = useState(null);

  // `initial` ({ species, fname }) pre-fills the pickers, so a page opened
  // from a link, or returned to, shows the genome it is displaying instead of
  // blank boxes. A link may carry just the filename: find the species it is
  // filed under.
  const speciesOf = (list, fname) => list.find((sp) => sp.filenames.includes(fname))?.species || "";
  const [selectedSpecies, setSelectedSpecies] = useState(
    () => initial?.species || (initial?.fname && cachedList ? speciesOf(cachedList.species || [], initial.fname) : "")
  );
  const [selectedFilename, setSelectedFilename] = useState(initial?.fname || "");

  useEffect(() => {
    if (cachedList) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await genomeCache.loadGenomes(() => api.getGenomes());
        if (cancelled) return;
        setSpeciesList(data.species || []);
        if (initial?.fname && !initial?.species) {
          const match = speciesOf(data.species || [], initial.fname);
          if (match) setSelectedSpecies(match);
        }
        setStatus("ready");
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : "Failed to load genome list.");
          setStatus("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const speciesOptions = useMemo(
    () =>
      speciesList.map((s) => ({
        value: s.species,
        label: s.species,
        hint: `${s.filenames.length}`,
      })),
    [speciesList]
  );

  const selectedEntry = useMemo(
    () => speciesList.find((s) => s.species === selectedSpecies),
    [speciesList, selectedSpecies]
  );

  // The server lists the reference genome first; it is flagged on the right.
  const filenameOptions = useMemo(() => {
    const refs = new Set(selectedEntry?.references ?? []);
    return (selectedEntry?.filenames ?? []).map((fname) => ({
      value: fname,
      label: fname,
      hint: refs.has(fname) ? "(reference)" : undefined,
    }));
  }, [selectedEntry]);

  const handleSpeciesSelect = (species) => {
    setSelectedSpecies(species);
    setSelectedFilename("");
    onSelect?.({ species, fname: "" });
  };

  const handleFilenameSelect = (fname) => {
    setSelectedFilename(fname);
    onSelect?.({ species: selectedSpecies, fname });
  };

  if (status === "loading") {
    return <p className="panel-caption">Loading genome list…</p>;
  }
  if (status === "error") {
    return <div className="error-banner">{error}</div>;
  }

  return (
    <div className="genome-selector">
      <Combobox
        id="species-select"
        label="Species"
        placeholder="Type to search species…"
        options={speciesOptions}
        value={selectedSpecies}
        onChange={handleSpeciesSelect}
      />

      <Combobox
        id="filename-select"
        label="Filename"
        placeholder="Type to search filenames…"
        disabledPlaceholder="Select a species first"
        options={filenameOptions}
        value={selectedFilename}
        onChange={handleFilenameSelect}
        disabled={!selectedSpecies}
      />
    </div>
  );
}

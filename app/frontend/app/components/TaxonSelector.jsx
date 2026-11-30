"use client";

import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import Combobox from "./Combobox.jsx";

// The list is a single mixed list of { kind: "genus" | "species", name },
// in the order the user added things. The server and the parent work with
// { genera: [...], species: [...] }; these convert between the two.
const toSelection = (list) => ({
  phyla: list.filter((i) => i.kind === "phylum").map((i) => i.name),
  genera: list.filter((i) => i.kind === "genus").map((i) => i.name),
  species: list.filter((i) => i.kind === "species").map((i) => i.name),
});
const toList = (sel) => [
  ...(sel.phyla ?? []).map((name) => ({ kind: "phylum", name })),
  ...sel.genera.map((name) => ({ kind: "genus", name })),
  ...sel.species.map((name) => ({ kind: "species", name })),
];
const sameContent = (a, b) => {
  const same = (x, y) => x.length === y.length && x.every((n) => y.includes(n));
  return same(a.genera, b.genera) && same(a.species, b.species) && same(a.phyla ?? [], b.phyla ?? []);
};

/**
 * Builds a list of genera and species, then applies it to the network
 * graph and the charts with the Query button -- an alternative to writing
 * a query below.
 *
 * One search box lists every genus and every species (each tagged as such,
 * a genus sitting right above its own species). Type and press Enter, or
 * click an option, to add it to the list. Nothing changes in the views
 * until Query is pressed, so any number of things can be added or removed
 * first. A genus brings in every genome
 * of that genus, a species just that species. The list is unique: the same
 * thing can't be added twice, a species already covered by a genus in the
 * list is refused, and adding a genus folds in any of its species already
 * listed.
 *
 * `applied` is the selection the views currently show (owned by the
 * parent, mirroring the server); `onApply(selection)` applies a new one.
 */
export default function TaxonSelector({ applied, onApply, error }) {
  const [phyla, setPhyla] = useState([]); // [{ phylum, genome_count, genera: [{ genus, genome_count, species: [{ species, genome_count }] }] }]
  const [status, setStatus] = useState("loading"); // loading | ready | error
  const [loadError, setLoadError] = useState(null);

  const [draft, setDraft] = useState(() => toList(applied)); // the list being built
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api.getTaxa();
        if (cancelled) return;
        setPhyla(data.phyla || []);
        setStatus("ready");
      } catch (e) {
        if (!cancelled) {
          setLoadError(e instanceof ApiError ? e.message : "Failed to load the taxa list.");
          setStatus("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // If the applied selection changes underneath us (running a query below
  // clears it), the list follows. Applying our own list changes `applied`
  // to the same content, which leaves the list, and its order, alone.
  const appliedKey = JSON.stringify(applied);
  useEffect(() => {
    setDraft((d) => (sameContent(toSelection(d), applied) ? d : toList(applied)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedKey]);

  // The genera of every phylum as one flat list, each remembering its phylum.
  const genera = useMemo(() => phyla.flatMap((p) => p.genera.map((g) => ({ ...g, phylum: p.phylum }))), [phyla]);

  // One merged list. Option values carry the kind ("genus:Escherichia",
  // "species:Escherichia coli") so a genus and a species can never clash,
  // and the hint tells them apart. Sorted by name, which puts a genus
  // directly above its species (a species name starts with its genus).
  const { options, speciesToGenus, genusToSpecies, genusToPhylum, phylumToGenera, phylumToSpecies } = useMemo(() => {
    const counts = new Map(); // species -> genome count
    const toGenus = new Map();
    const byGenus = new Map();
    const toPhylum = new Map(); // genus -> phylum
    const byPhylumG = new Map(); // phylum -> Set(genus)
    const byPhylumS = new Map(); // phylum -> Set(species)
    for (const g of genera) {
      byGenus.set(g.genus, new Set(g.species.map((s) => s.species)));
      toPhylum.set(g.genus, g.phylum);
      if (!byPhylumG.has(g.phylum)) byPhylumG.set(g.phylum, new Set());
      if (!byPhylumS.has(g.phylum)) byPhylumS.set(g.phylum, new Set());
      byPhylumG.get(g.phylum).add(g.genus);
      g.species.forEach((s) => byPhylumS.get(g.phylum).add(s.species));
      for (const s of g.species) {
        counts.set(s.species, (counts.get(s.species) || 0) + s.genome_count);
        if (!toGenus.has(s.species)) toGenus.set(s.species, g.genus);
      }
    }
    const rank = { phylum: 0, genus: 1, species: 2 };
    const all = [
      ...phyla.map((p) => ({
        kind: "phylum",
        label: p.phylum,
        value: `phylum:${p.phylum}`,
        hint: `phylum · ${p.genome_count}`,
      })),
      ...genera.map((g) => ({
        kind: "genus",
        label: g.genus,
        value: `genus:${g.genus}`,
        hint: `genus · ${g.genome_count}`,
      })),
      ...[...counts.entries()].map(([sp, n]) => ({
        kind: "species",
        label: sp,
        value: `species:${sp}`,
        hint: `species · ${n}`,
      })),
    ].sort((a, b) => a.label.localeCompare(b.label) || rank[a.kind] - rank[b.kind]);
    return {
      options: all.map(({ value, label, hint }) => ({ value, label, hint })),
      speciesToGenus: toGenus,
      genusToSpecies: byGenus,
      genusToPhylum: toPhylum,
      phylumToGenera: byPhylumG,
      phylumToSpecies: byPhylumS,
    };
  }, [genera, phyla]);

  const has = (kind, name) => draft.some((i) => i.kind === kind && i.name === name);

  const addPhylum = (name) => {
    if (has("phylum", name)) {
      setNotice(`Phylum ${name} is already in the list.`);
      return;
    }
    const genera = phylumToGenera.get(name) || new Set();
    const species = phylumToSpecies.get(name) || new Set();
    const folded = draft.filter((i) => (i.kind === "genus" && genera.has(i.name)) || (i.kind === "species" && species.has(i.name)));
    setDraft([...draft.filter((i) => !folded.includes(i)), { kind: "phylum", name }]);
    setNotice(
      folded.length
        ? `Added phylum ${name}; ${folded.length} of its genera/species already in the list ${folded.length === 1 ? "was" : "were"} folded into it.`
        : null
    );
  };

  const addGenus = (name) => {
    if (has("genus", name)) {
      setNotice(`Genus ${name} is already in the list.`);
      return;
    }
    const phylum = genusToPhylum.get(name);
    if (phylum && has("phylum", phylum)) {
      setNotice(`${name} is already covered by phylum ${phylum} in the list.`);
      return;
    }
    const covered = genusToSpecies.get(name) || new Set();
    const folded = draft.filter((i) => i.kind === "species" && covered.has(i.name));
    setDraft([...draft.filter((i) => !folded.includes(i)), { kind: "genus", name }]);
    setNotice(
      folded.length
        ? `Added genus ${name}; ${folded.length} of its species already in the list ${folded.length === 1 ? "was" : "were"} folded into it.`
        : null
    );
  };

  const addSpecies = (name) => {
    if (has("species", name)) {
      setNotice(`Species ${name} is already in the list.`);
      return;
    }
    const genus = speciesToGenus.get(name);
    if (genus && has("genus", genus)) {
      setNotice(`${name} is already covered by genus ${genus} in the list.`);
      return;
    }
    const phylum = genusToPhylum.get(genus);
    if (phylum && has("phylum", phylum)) {
      setNotice(`${name} is already covered by phylum ${phylum} in the list.`);
      return;
    }
    setDraft([...draft, { kind: "species", name }]);
    setNotice(null);
  };

  const handlePick = (value) => {
    const i = value.indexOf(":");
    const kind = value.slice(0, i);
    const name = value.slice(i + 1);
    if (kind === "phylum") addPhylum(name);
    else if (kind === "genus") addGenus(name);
    else addSpecies(name);
  };

  const handleRemove = (kind, name) => {
    setDraft(draft.filter((i) => !(i.kind === kind && i.name === name)));
    setNotice(null);
  };

  const handleClear = () => {
    setDraft([]);
    setNotice(null);
  };

  const dirty = !sameContent(toSelection(draft), applied);

  const handleQuery = () => {
    if (!dirty) return;
    setNotice(null);
    onApply(toSelection(draft));
  };

  if (status === "loading") {
    return <p className="taxon-help">Loading taxa…</p>;
  }
  if (status === "error") {
    return <div className="error-banner">{loadError}</div>;
  }

  return (
    <div className="taxon-selector">
      <div className="genome-selector taxon-selector-row">
        <Combobox
          id="taxon-select"
          label="Phylum, genus or species"
          placeholder="Type a phylum, genus or species and press Enter…"
          options={options}
          value=""
          onChange={handlePick}
          clearOnSelect
        />
        <button
          type="button"
          className={`btn taxon-query${dirty ? " btn-primary" : ""}`}
          onClick={handleQuery}
          disabled={!dirty}
          title={
            dirty
              ? "Show this list in the graph and the charts"
              : "The graph and charts already show this list"
          }
        >
          Query
        </button>
      </div>

      {error && <div className="error-banner" style={{ marginTop: 12 }}>{error}</div>}

      {draft.length > 0 && (
        <div className="taxon-list">
          <ul className="taxon-chips" aria-label="Phyla, genera and species to show">
            {draft.map(({ kind, name }) => (
              <li key={`${kind}:${name}`} className="taxon-chip">
                <span className="taxon-chip-kind">{kind}</span>
                <span>{name}</span>
                <button
                  type="button"
                  className="taxon-chip-remove"
                  aria-label={`Remove ${kind} ${name}`}
                  onClick={() => handleRemove(kind, name)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-danger taxon-clear" onClick={handleClear}>
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}

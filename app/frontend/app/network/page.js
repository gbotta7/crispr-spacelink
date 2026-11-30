"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import * as viewCache from "../../lib/viewCache.js";
import { buildColorMap } from "../../lib/taxonColors.js";
import NetworkGraph from "../components/NetworkGraph.jsx";
import { precomputeNetworkLayout } from "../../lib/networkLayout.js";
import StatsBar from "../components/StatsBar.jsx";
import ArrayChart from "../components/ArrayChart.jsx";
import TaxonGraph from "../components/TaxonGraph.jsx";
import BarChart from "../components/BarChart.jsx";
import QueryConsole from "../components/QueryConsole.jsx";
import PlotSpinner from "../components/PlotSpinner.jsx";
import TaxonSelector from "../components/TaxonSelector.jsx";
import { useSession } from "../components/SessionProvider.jsx";

// One piece of data for the page (the network, or a chart) read through the
// view cache. It starts out showing what is already stored for the current
// filter, so coming back to the page paints immediately; otherwise it fetches,
// and keeps showing the previous data (with `loading` set) until the new data
// arrives. `onOtherFilter` is called if the server turns out to have answered
// for a different filter than the one asked about.
function useCachedResource({ enabled, filterKey, resource, fetcher, onOtherFilter, onError }) {
  const [data, setData] = useState(() => viewCache.peek(filterKey, resource));
  const [loading, setLoading] = useState(false);
  const latest = useRef({});
  latest.current = { fetcher, onOtherFilter, onError };

  useEffect(() => {
    if (!enabled) return;
    const stored = viewCache.peek(filterKey, resource);
    if (stored !== undefined) {
      setData(stored);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    viewCache
      .load(filterKey, resource, () => latest.current.fetcher())
      .then((value) => {
        if (cancelled) return;
        if (value?.filter_key && value.filter_key !== filterKey) {
          latest.current.onOtherFilter(value.filter_key);
          return;
        }
        setData(value);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoading(false);
        latest.current.onError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, filterKey, resource]);

  return [data, loading];
}

// The genus/species graph itself (nodes, positions, edges) is the same for every
// query; only `selected` changes. It is therefore fetched in full once per page
// load and kept here, and a query only asks for `selected`, which is merged into
// the SAME graph object. Its `levels` therefore stay the very same objects across
// queries, so TaxonGraph's layout and view caches (keyed by them) stay valid.
let staticTaxonGraph = null;
async function fetchTaxonGraph() {
  if (staticTaxonGraph) {
    const selection = await api.getTaxonGraphSelected();
    return { ...staticTaxonGraph, ...selection };
  }
  const full = await api.getTaxonGraph();
  const { selected, filtered, filter_key, ...graph } = full; // eslint-disable-line no-unused-vars
  staticTaxonGraph = graph;
  return full;
}

export default function NetworkPage() {
  // The server session is created once by the app shell (see
  // components/SessionProvider.jsx); the page only needs to know it is ready.
  const { state: sessionState, reportError: setSessionError } = useSession();
  const ready = sessionState === "ready";

  // Which filter the data on screen belongs to: "initial" while nothing is
  // queried or selected, otherwise a name the server gave the current query
  // (see Session.filter_key). Everything loaded is filed under it in the view
  // cache, which keeps the initial pages and the last query across visits to
  // other pages.
  const [filterKey, setFilterKey] = useState(viewCache.getCurrentKey);
  // True from the moment a query/selection starts until the server has said
  // which filter it produced; keeps the spinners on in the meantime.
  const [filterPending, setFilterPending] = useState(false);
  const adoptFilter = useCallback((key) => {
    viewCache.setCurrentKey(key);
    setFilterKey(key);
    setFilterPending(false);
  }, []);

  // When true, the network is built only from spacer hits that land on
  // plasmid contigs (is_plasmid = 1). Only the network is affected. Kept in
  // the view cache so the page comes back showing the variant you left.
  const [plasmidOnly, setPlasmidOnlyState] = useState(() => viewCache.ui.plasmidOnly);
  const setPlasmidOnly = useCallback((value) => {
    viewCache.ui.plasmidOnly = value;
    setPlasmidOnlyState(value);
  }, []);

  // What the network colours its genomes by (genus or species). Independent of the
  // genus/species graph's level below; both are kept in the view cache so the page
  // comes back showing the ones you left.
  const [networkColorBy, setNetworkColorByState] = useState(() => viewCache.ui.networkColorBy);
  const setNetworkColorBy = useCallback((value) => {
    viewCache.ui.networkColorBy = value;
    setNetworkColorByState(value);
  }, []);

  // Which level (genus or species) the genus/species graph shows.
  const [taxonLevel, setTaxonLevelState] = useState(() => viewCache.ui.taxonLevel);
  const setTaxonLevel = useCallback((value) => {
    viewCache.ui.taxonLevel = value;
    setTaxonLevelState(value);
  }, []);

  // Genera/species picked in the TaxonSelector. Mirrors the server's
  // session.taxon_selection, which is what actually filters the views.
  const [selection, setSelectionState] = useState(() => viewCache.ui.selection);
  const setSelection = useCallback((sel) => {
    const plain = { genera: sel.genera, species: sel.species, phyla: sel.phyla ?? [] };
    viewCache.ui.selection = plain;
    setSelectionState(plain);
  }, []);
  const [selectionError, setSelectionError] = useState(null);

  // The height of the two stacked bar charts on the left of the genus/species
  // graph. The graph is given the same height, so the three line up.
  const chartsRef = useRef(null);
  const [chartsHeight, setChartsHeight] = useState(null);
  useEffect(() => {
    const el = chartsRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setChartsHeight(h);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready]);
  // Bumped whenever a taxon selection takes over from a query, so the
  // QueryConsole drops its now-stale result table.
  const [queryResetToken, setQueryResetToken] = useState(0);

  // The filter lives on the server and outlives this page (it stays in force
  // while you visit /genome), so check on arrival that it is still the one
  // the cached data belongs to. Normally it is, and nothing is refetched.
  useEffect(() => {
    let cancelled = false;
    api
      .getSelection()
      .then((sel) => {
        if (cancelled) return;
        setSelection(sel);
        if (sel.filter_key !== viewCache.getCurrentKey()) adoptFilter(sel.filter_key);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setSelection, adoptFilter]);

  const handleQueryStart = useCallback(() => {
    setFilterPending(true);
  }, []);

  // Applies a new taxon selection: updates the list at once, tells the
  // server (in order, so quick successive clicks can't arrive shuffled), and
  // adopts the filter it reports. A non-empty selection replaces any query
  // result server-side, so the query console is reset too.
  const selectionQueue = useRef(Promise.resolve());
  const applySelection = useCallback(
    (next) => {
      setSelection(next);
      setSelectionError(null);
      setFilterPending(true);
      selectionQueue.current = selectionQueue.current
        .then(() => api.setSelection(next))
        .then((res) => {
          adoptFilter(res.filter_key);
          if (next.genera.length || next.species.length || next.phyla.length) setQueryResetToken((t) => t + 1);
        })
        .catch(async (e) => {
          setSelectionError(e instanceof ApiError ? e.message : "Could not apply the selection.");
          try {
            const sel = await api.getSelection(); // fall back to what the server really has
            setSelection(sel);
            adoptFilter(sel.filter_key);
          } catch {
            setFilterPending(false);
          }
        });
    },
    [setSelection, adoptFilter]
  );

  // Running (or clearing) a query changes the filter and replaces the taxon
  // selection server-side; ask what it is now.
  const handleQueryResultChange = useCallback(() => {
    api
      .getSelection()
      .then((sel) => {
        setSelection(sel);
        adoptFilter(sel.filter_key);
      })
      .catch(() => setFilterPending(false));
  }, [setSelection, adoptFilter]);

  const reportLoadError = useCallback(
    (e) => setSessionError(e instanceof ApiError ? e.message : "Failed to load data."),
    [setSessionError]
  );

  // The network and each chart load independently, so flipping the plasmid
  // toggle only needs a different network and a slow chart doesn't hold the
  // others up. All of them go through the view cache.
  const common = { enabled: ready, filterKey, onOtherFilter: adoptFilter, onError: reportLoadError };
  const [network, networkLoading] = useCachedResource({
    ...common,
    resource: `network:${plasmidOnly}`,
    fetcher: () => api.getNetwork(plasmidOnly),
  });
  const [featureChart, featuresLoading] = useCachedResource({
    ...common,
    resource: "feature-types",
    fetcher: () => api.getFeatureTypeChart(),
  });
  const [phageChart, phageLoading] = useCachedResource({
    ...common,
    resource: "phage",
    fetcher: () => api.getPhageChart(),
  });
  const [arrayChart, arraysLoading] = useCachedResource({
    ...common,
    resource: "arrays",
    fetcher: () => api.getArrayChart(),
  });

  // The genus/species graph itself never changes with the query; the answer only
  // adds which genera/species the query covers, so it is cached like the rest.
  const [taxonGraph, taxonGraphLoading] = useCachedResource({
    ...common,
    resource: "taxon-graph",
    fetcher: fetchTaxonGraph,
  });

  // ONE colour for every genus and species, worked out here and handed to both
  // graphs, so they cannot disagree. Genera and species each have their own
  // colour (a species does NOT take its genus's). The colours are handed out again
  // at every query, to the taxa that are in it (see `startOver` below); with no
  // query, to all of them. The order they are handed out in is the server's fixed
  // order over the whole dataset (taxonGraph.color_order).
  const fixedOrder = taxonGraph?.color_order ?? network?.color_order ?? null;
  const fallbackNodes = fixedOrder ? null : network?.nodes; // only if the server sent no order at all
  const taxonColors = useMemo(() => {
    const listOf = (key) =>
      Array.from(new Set((fallbackNodes ?? []).map((n) => n[key]).filter((v) => v && v !== "unknown"))).sort();
    const orderOf = (key) => fixedOrder?.[key] ?? listOf(key);
    // A new query starts the colours over: only the taxa IN the query are coloured,
    // and they take the palette from its first (most distinct) colours, in the
    // server's fixed order. With no query, every taxon is in. The network and the
    // genus/species graph both read this one map, so a taxon has one colour in both,
    // for genera and for species alike.
    const inQuery = taxonGraph?.selected ?? null; // { genus: [...], species: [...] } or null
    const startOver = (key) => {
      const order = orderOf(key);
      if (!inQuery?.[key]) return order;
      const keep = new Set(inQuery[key]);
      return order.filter((name) => keep.has(name));
    };
    return { phylum: buildColorMap(startOver("phylum")), genus: buildColorMap(startOver("genus")), species: buildColorMap(startOver("species")) };
  }, [fixedOrder, fallbackNodes, taxonGraph?.selected]);

  const loadingNetwork = filterPending || networkLoading;
  const loadingTaxa = filterPending || taxonGraphLoading;
  const loadingCharts = filterPending || featuresLoading || phageLoading;
  const loadingArrays = filterPending || arraysLoading;

  // Once everything visible has arrived, quietly fetch the other plasmid
  // variant in the background, and lay it out too, so the first toggle is
  // instant (it is kept with the rest, so it stays instant after a visit to
  // another page). This runs at start-up and again after every query.
  useEffect(() => {
    if (!ready || loadingNetwork || loadingCharts || loadingArrays || loadingTaxa) return;
    viewCache
      .load(filterKey, `network:${!plasmidOnly}`, () => api.getNetwork(!plasmidOnly))
      .then(precomputeNetworkLayout)
      .catch(() => {});
  }, [ready, loadingNetwork, loadingCharts, loadingArrays, loadingTaxa, filterKey, plasmidOnly]);

  return (
      <>
          <section className="panel">
            <div className="panel-title-row">
              <div className="panel-eyebrow">Network browser</div>
              <div className="app-status">
                <span
                  className={
                    "status-dot " +
                    (sessionState === "ready" ? "" : sessionState === "error" ? "dot-error" : "dot-pending")
                  }
                />
                {sessionState === "ready" && "Connected"}
                {sessionState === "pending" && "Connecting…"}
                {sessionState === "error" && "Connection failed"}
              </div>
            </div>
            {network?.warning && <div className="warning-banner">{network.warning}</div>}
            <TaxonSelector applied={selection} onApply={applySelection} error={selectionError} />
            <div className="plot-wrap">
              <NetworkGraph
                data={network}
                colors={taxonColors}
                colorByChoice={networkColorBy}
                onColorByChange={setNetworkColorBy}
                plasmidOnly={plasmidOnly}
                onPlasmidOnlyChange={setPlasmidOnly}
              />
              <PlotSpinner show={loadingNetwork} />
            </div>
            <StatsBar stats={network?.stats} />
          </section>

          <div className="panel-split">
          <section className="panel">
            <div className="panel-eyebrow">Hit features' stats</div>
            <div className="panel-row" ref={chartsRef}>
              <div>
                <p className="panel-caption">Hit features' classes</p>
                <div className="plot-wrap">
                  <BarChart data={featureChart?.data} xKey="feature_type" yKey="count" color="#0C447C" />
                  <PlotSpinner show={loadingCharts} />
                </div>
              </div>
              <div>
                <p className="panel-caption">Hit phage and non-phage features</p>
                <div className="plot-wrap">
                  <BarChart data={phageChart?.data} xKey="category" yKey="count" color="#0C447C" />
                  <PlotSpinner show={loadingCharts} />
                </div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-eyebrow panel-eyebrow-center">Taxa interaction graph</div>
            <div className="plot-wrap">
              <TaxonGraph data={taxonGraph} height={chartsHeight} level={taxonLevel} onLevelChange={setTaxonLevel} colors={taxonColors} />
              <PlotSpinner show={loadingTaxa} />
            </div>
          </section>
          </div>

          <section className="panel">
            <div className="panel-eyebrow panel-eyebrow-sm">CRISPR arrays per species</div>
            <p className="chart-note">
              Numbers above the bars: average arrays per genome, among genomes with at least one array (0 for a species with none)
              {arrayChart?.species_total != null
                ? ` · ${arrayChart.species_total} species in the dataset, ${arrayChart.species_with_array} with at least one array`
                : ""}
              {arrayChart?.filtered ? ". Species outside the selection are faded and show the whole dataset" : ""}.
            </p>
            <div className="plot-wrap">
              <ArrayChart data={arrayChart?.data} filtered={!!arrayChart?.filtered} />
              <PlotSpinner show={loadingArrays} />
            </div>
          </section>

          <section className="panel">
            <div className="panel-eyebrow panel-eyebrow-sm">Query</div>
            <QueryConsole onResultChange={handleQueryResultChange} onQueryStart={handleQueryStart} resetToken={queryResetToken} />
          </section>
      </>
  );
}

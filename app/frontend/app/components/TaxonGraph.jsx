"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import NodeTooltip from "./NodeTooltip.jsx";

// How many spacers link the genera (or species) of the dataset. One node per
// taxon, an edge between two taxa whose weight is the number of SHARED SPACERS
//
//     (distinct spacers of A that hit B) + (distinct spacers of B that hit A)
//
// Edge thickness is linear in it, and the layout (computed on the server, fixed
// for the whole dataset) pulls two taxa together in proportion to it. This
// component only draws that layout: nothing is recomputed in the browser, so a
// query never moves anything. A query only says which genera/species it covers
// (`data.selected`), and the others are greyed out. The smallest edge that is
// drawn comes from the server (`data.min_shared_spacers`, which is
// TAXON_GRAPH_MIN_SHARED_SPACERS in taxon_graph.py): an edge needs AT LEAST that
// many shared spacers. Taxa with no such edge are not drawn at all; above that,
// the slider fades the taxa it leaves without an edge.
//
// It behaves like the genome network: Ctrl+scroll or pinch to zoom, drag to
// move, and a taxon's name appears only while the pointer is over its node.
// Node colours are the ones the network uses for the same genus or species: the
// page builds one colour map per level (from the server's fixed order, so it never
// changes with a query) and hands it to both. The level chosen here is independent
// of what the network is coloured by; a taxon without a colour is grey. Node size follows the taxon's total shared spacers.

const UNCOLORED = "#8a9598"; // a taxon the colour map does not know
const DEFAULT_HEIGHT = 480; // used until the page tells the graph how tall to be
const PAD_X = 52;
const PAD_Y = 34;
const SLIDER_RESERVE = 64; // px at the bottom of the panel taken by the edge-threshold slider
const NODE_R_MIN = 5; // px, a taxon that shares few spacers (the network's nodes are 6)
const NODE_R_MAX = 12; // px, the taxon that shares the most
const EDGE_W_MIN = 1;
const EDGE_W_MAX = 6;
// Compact layout, like the genome network: a force layout of the taxa that are still drawn,
// fitted inside the panel with one uniform scale.
const LAYOUT_LINK_DISTANCE = 26; // px between two linked taxa before the final fit
const LAYOUT_GRAVITY = 0.07; // pull to the centre: keeps separate groups close together
const MAX_LAYOUT_MAGNIFY = 1.6; // the fit never enlarges the layout more than this
const OVERLAP_GAP = 2; // px kept between two discs
const NODE_STROKE = "#0a1213"; // same outline as the genome network
const EDGE_COLOR = "#aab4b7";
const NOT_IN_QUERY_GREY = "#b4bdc0"; // taxa outside the query are plain grey, not just faded
const OUT_OF_QUERY_ALPHA = 0.3; // opacity of the grey discs of taxa outside the query
const FADED = 0.13; // opacity of a taxon with no edge at or above the slider's threshold
const FADED_EDGE = 0.05; // an edge with at least one end not in the query
const EDGE_OPACITY = 0.5;

// Zoom and pan, as in the genome network.
const ZOOM_SENSITIVITY = 0.01;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 8;
const NODE_ZOOM_EXP = 0.35;
// On-screen size of a node, as in the genome network: it shrinks with the zoom-out, and when zooming
// in it grows more slowly than the distances. The group is scaled by k, so this returns the factor
// that is applied to the node alone to get there (net(k) / k).
const nodeScaleFor = (k) => (k <= 1 ? k : Math.pow(k, NODE_ZOOM_EXP)) / k;
const PAN_PADDING = 40;
const FIT = { x: 0, y: 0, k: 1 }; // the layout is already fitted to the panel at k = 1

// What survives leaving the page, the same way NetworkGraph keeps its layout.
// The page gets the very same `data` object back from the view cache (lib/viewCache.js)
// when you return, so everything below is keyed by the level's own data (a
// WeakMap, so entries disappear with it when the view cache drops a query):
//   * viewState: how the user left the graph (zoom/pan and the edge threshold).
// Together with the last measured width (so the first render already uses the
// right one) the graph comes back exactly as it was on the first paint.
//
// The smallest edge that is drawn (an edge needs at least this many shared
// spacers) is the server's `data.min_shared_spacers`. The slider and the number
// box start there and cannot go below it. This value is used only until the
// server's one is available (it is the same number as in taxon_graph.py).
const FALLBACK_MIN_EDGE_SPACERS = 10;

const viewState = new WeakMap(); // levelData -> { transform, minSpacers }
let lastWidth = 560;

// The edges and nodes. Memoised so that panning and zooming (which update the
// parent many times a second) don't rebuild hundreds of SVG elements: it only
// redraws when the graph or the set of faded taxa changes.
const GraphContent = memo(function GraphContent({ placed, edges, maxWeight, colorOf, selected, linked, onHover }) {
  const inQuery = (id) => selected === null || selected.has(id);
  return (
    <>
      <g stroke={EDGE_COLOR} strokeLinecap="round" pointerEvents="none">
        {edges.map((e) => {
          const s = placed.get(e.source);
          const t = placed.get(e.target);
          if (!s || !t) return null;
          // strokeOpacity, not opacity: see NetworkGraph.jsx (opacity makes the
          // browser draw every line into its own offscreen buffer).
          return (
            <line
              key={`${e.source}|${e.target}`}
              x1={s.px}
              y1={s.py}
              x2={t.px}
              y2={t.py}
              strokeWidth={EDGE_W_MIN + ((EDGE_W_MAX - EDGE_W_MIN) * e.weight) / maxWeight}
              strokeOpacity={e.both ? EDGE_OPACITY : FADED_EDGE}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </g>
      <g>
        {/* SVG paints in document order, so the taxa outside the query come first
            (underneath) and the queried ones last (on top). */}
        {[...placed.values()]
          .sort((a, b) => Number(inQuery(a.id)) - Number(inQuery(b.id)))
          .map((n) => {
          const inQ = inQuery(n.id);
          // `linked`: the taxon still has an edge at or above the slider's threshold; if not, it is faded.
          const isLinked = linked === null || linked.has(n.id);
          return (
            <circle
              key={n.id}
              cx={n.px}
              cy={n.py}
              r={n.r}
              fill={inQ ? colorOf(n.id) : NOT_IN_QUERY_GREY}
              fillOpacity={!inQ ? OUT_OF_QUERY_ALPHA : isLinked ? 1 : FADED}
              stroke={NODE_STROKE}
              strokeWidth={1}
              strokeOpacity={!inQ ? 0.2 : isLinked ? 0.85 : FADED}
              vectorEffect="non-scaling-stroke"
              style={{
                cursor: "default",
                // The group is scaled by the zoom; this undoes (all or part of) that for the node
                // alone, around its own centre, so zooming moves the nodes apart instead of
                // making them bigger. --node-scale is set on the <svg> (see TaxonGraph below).
                transform: "scale(var(--node-scale, 1))",
                transformBox: "fill-box",
                transformOrigin: "center",
              }}
              onMouseEnter={() => onHover(n, inQ, isLinked)}
              onMouseLeave={() => onHover(null, true, true)}
            />
          );
        })}
      </g>
    </>
  );
});

// What the label says about a taxon: how many genomes it has and the share of
// its OWN spacers that hit another genus/species (distinct spacers, so a spacer
// that hits several is counted once). Not the number of shared spacers: that is
// what the edges show, and as a taxon total it would count a spacer once per edge.
function tooltipLabel(node, covered, linked = true, digits = 1) {
  const genomes = `${node.n_genomes.toLocaleString("en-US")} ${node.n_genomes === 1 ? "genome" : "genomes"}`;
  const share =
    node.n_spacers > 0
      ? `${((100 * node.n_spacers_shared) / node.n_spacers).toFixed(digits)}% of spacers shared`
      : "no spacers on record";
  return `${node.id} · ${genomes} · ${share}${covered ? "" : " · not in the query"}${linked ? "" : " · no edge at or above the threshold"}`;
}

export default function TaxonGraph({ data, level, onLevelChange, colors, height: heightProp }) {
  // The page can pass the height the graph should have (to line up with the charts beside it).
  const HEIGHT = heightProp > 100 ? Math.round(heightProp) : DEFAULT_HEIGHT;
  const containerRef = useRef(null);
  const gRef = useRef(null);
  const svgRef = useRef(null);
  const dragState = useRef(null);
  const levelData = data?.levels?.[level];
  const restored = levelData ? viewState.get(levelData) : undefined; // only used by the first render
  // The smallest edge that is drawn: the server's value (an edge needs at least this many shared spacers).
  const minEdge = data?.min_shared_spacers ?? FALLBACK_MIN_EDGE_SPACERS;
  const [width, setWidth] = useState(lastWidth);
  const [transform, setTransform] = useState(() => restored?.transform ?? FIT);
  const [tooltip, setTooltip] = useState(null);
  // Only edges with at least this many shared spacers are drawn (never fewer than minEdge).
  const [minSpacers, setMinSpacers] = useState(() => Math.max(minEdge, restored?.minSpacers ?? 0));
  const [minDraft, setMinDraft] = useState(() => String(Math.max(minEdge, restored?.minSpacers ?? 0))); // what is typed in the box

  // `data` can still be missing on the first render; if the server's minimum differs from the
  // fallback, bring the slider up to it once it arrives.
  useEffect(() => {
    setMinSpacers((m) => Math.max(m, minEdge));
    setMinDraft((d) => String(Math.max(Number(d) || 0, minEdge)));
  }, [minEdge]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      // Only a real width is remembered: the container reports 0 when the page is left.
      if (w > 0) {
        lastWidth = w;
        setWidth(w);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The colours come from the page, which hands the very same map to the network.
  // Memoised: it is a prop of the memoised GraphContent, which must not redraw on every pan.
  const levelColors = colors?.[level];
  const colorOf = useMemo(() => (id) => levelColors?.[id] ?? UNCOLORED, [levelColors]);
  const selected = useMemo(() => (data?.selected ? new Set(data.selected[level] ?? []) : null), [data, level]);

  // Two thresholds. A taxon with no edge of at least minEdge shared spacers is not drawn at all, and
  // the layout is worked out for the rest only, so it does not move when the slider does. The slider
  // then goes up from there: edges below it are hidden, and a taxon left with no edge at or above it
  // stays where it is but is faded.
  const baseEdges = useMemo(() => (levelData ? levelData.edges.filter((e) => e.weight >= minEdge) : []), [levelData, minEdge]);
  const baseIds = useMemo(() => {
    const set = new Set();
    for (const e of baseEdges) {
      set.add(e.source);
      set.add(e.target);
    }
    return set;
  }, [baseEdges]);
  const thresholdEdges = useMemo(() => baseEdges.filter((e) => e.weight >= minSpacers), [baseEdges, minSpacers]);
  const linked = useMemo(() => {
    const set = new Set();
    for (const e of thresholdEdges) {
      set.add(e.source);
      set.add(e.target);
    }
    return set;
  }, [thresholdEdges]);

  // Where every node goes in the panel: a force layout of the taxa that are drawn (those with an edge
  // of at least minEdge shared spacers), started from the server's layout.
  const drawing = useMemo(() => {
    const nodes = (levelData?.nodes ?? []).filter((n) => baseIds.has(n.id));
    if (!levelData || nodes.length === 0) return null;

    // Taxa without any edge (or none of at least minEdge shared spacers) are not drawn at all.
    // The slider is laid over the bottom of the panel: keep the nodes clear of it.
    const mainH = HEIGHT - SLIDER_RESERVE;

    const maxStrength = Math.max(...nodes.map((n) => n.strength), 1);
    const placedList = nodes.map((n) => ({
      ...n,
      px: 0,
      py: 0,
      r: NODE_R_MIN + (NODE_R_MAX - NODE_R_MIN) * Math.sqrt(n.strength / maxStrength),
    }));

    if (placedList.length > 0) {
      // A small force layout over the taxa that are drawn, like the genome network's: linked taxa
      // sit close (the heavier the edge, the closer), and a weak pull to the centre keeps separate
      // groups next to each other instead of far apart. It starts from the server's layout, so the
      // groups keep their general arrangement.
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of placedList) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
      const seedSpan = Math.sqrt(placedList.length) * 40;
      const seedK = seedSpan / Math.max(maxX - minX, maxY - minY, 1e-9);
      placedList.forEach((n) => {
        n.x = (n.x - (minX + maxX) / 2) * seedK;
        n.y = (n.y - (minY + maxY) / 2) * seedK;
      });
      const ids = new Set(placedList.map((n) => n.id));
      const links = baseEdges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => ({ source: e.source, target: e.target, weight: e.weight }));
      const degree = new Map();
      links.forEach((l) => {
        degree.set(l.source, (degree.get(l.source) || 0) + 1);
        degree.set(l.target, (degree.get(l.target) || 0) + 1);
      });
      const heaviest = Math.max(...links.map((l) => l.weight), 1);
      const sim = forceSimulation(placedList)
        .force("link", forceLink(links).id((d) => d.id).distance(LAYOUT_LINK_DISTANCE).strength((l) => 0.25 + 0.75 * (l.weight / heaviest)))
        .force("charge", forceManyBody().strength((d) => -(10 + 4 * Math.sqrt(degree.get(d.id) || 1))).distanceMax(200).theta(0.9))
        .force("x", forceX(0).strength(LAYOUT_GRAVITY))
        .force("y", forceY(0).strength(LAYOUT_GRAVITY))
        .force("collide", forceCollide((d) => d.r + OVERLAP_GAP))
        .alphaDecay(0.03)
        .stop();
      for (let i = 0; i < 300 && sim.alpha() > sim.alphaMin(); i++) sim.tick();

      // Fit everything inside the panel with one uniform scale (never magnified much beyond 1).
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const n of placedList) {
        x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r);
        y0 = Math.min(y0, n.y - n.r); y1 = Math.max(y1, n.y + n.r);
      }
      const scale = Math.min(
        (width - 2 * PAD_X) / Math.max(x1 - x0, 1e-9),
        (mainH - 2 * PAD_Y) / Math.max(y1 - y0, 1e-9),
        MAX_LAYOUT_MAGNIFY
      );
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      placedList.forEach((n) => {
        n.px = width / 2 + (n.x - cx) * scale;
        n.py = mainH / 2 + (n.y - cy) * scale;
      });
    }

    const placed = new Map(placedList.map((n) => [n.id, n]));
    return { placed, maxWeight: levelData.max_weight || 1 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelData, width, HEIGHT, baseIds]);

  // Edges between two covered taxa on top, the faded ones underneath; within
  // each group the heaviest last.
  const edges = useMemo(() => {
    if (!drawing) return [];
    return thresholdEdges
      .map((e) => ({ ...e, both: selected === null || (selected.has(e.source) && selected.has(e.target)) }))
      .sort((a, b) => Number(a.both) - Number(b.both) || a.weight - b.weight);
  }, [thresholdEdges, drawing, selected]);

  // --- zoom and pan, the same way the genome network does them ---------------
  const transformRef = useRef(transform);
  const rafIdRef = useRef(null);
  // Wheel events can fire much faster than the screen repaints: the <g> is
  // moved directly, and React state follows at most once per animation frame.
  const scheduleTransform = useCallback((next) => {
    transformRef.current = next;
    if (gRef.current) gRef.current.setAttribute("transform", `translate(${next.x} ${next.y}) scale(${next.k})`);
    if (svgRef.current) svgRef.current.style.setProperty("--node-scale", String(nodeScaleFor(next.k)));
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        setTransform(transformRef.current);
      });
    }
  }, []);
  useEffect(
    () => () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    },
    []
  );

  const maxWeight = Math.max(minEdge, Math.ceil(levelData?.max_weight ?? 1));
  const applyMin = useCallback(
    (v) => {
      const n = Math.min(maxWeight, Math.max(minEdge, Math.round(Number(v)) || 0));
      setMinSpacers(n);
      setMinDraft(String(n));
    },
    [maxWeight, minEdge]
  );
  // A new level has other weights: back to the minimum threshold. (Not on the first
  // render: coming back to the page keeps the threshold the user had.)
  const prevLevel = useRef(level);
  useEffect(() => {
    if (prevLevel.current === level) return;
    prevLevel.current = level;
    setMinSpacers(minEdge);
    setMinDraft(String(minEdge));
  }, [level, minEdge]);

  // Back to the fitted view when the level or the panel's width changes. (Not
  // when the data does: a query must not move the graph the user has zoomed.
  // And not on the first render, which keeps the view the user left.)
  const prevView = useRef({ level, width });
  useEffect(() => {
    const prev = prevView.current;
    if (prev.level === level && prev.width === width) return;
    prevView.current = { level, width };
    scheduleTransform(FIT);
    setTooltip(null);
  }, [level, width, scheduleTransform]);

  // Remember how the graph is left, for the next visit. Declared after the
  // reset above on purpose: transformRef is already the fitted view by then
  // when the level changed.
  useEffect(() => {
    if (levelData) viewState.set(levelData, { transform: transformRef.current, minSpacers });
  }, [levelData, transform, minSpacers]);

  // The area the graph may be moved within: its own extent plus a margin.
  const boundsRef = useRef(null);
  boundsRef.current = useMemo(() => {
    if (!drawing) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of drawing.placed.values()) {
      if (n.px < minX) minX = n.px;
      if (n.px > maxX) maxX = n.px;
      if (n.py < minY) minY = n.py;
      if (n.py > maxY) maxY = n.py;
    }
    return { minX: minX - PAN_PADDING, maxX: maxX + PAN_PADDING, minY: minY - PAN_PADDING, maxY: maxY + PAN_PADDING };
  }, [drawing]);
  const widthRef = useRef(width);
  widthRef.current = width;
  const heightRef = useRef(HEIGHT);
  heightRef.current = HEIGHT;

  const clampAxis = (value, worldMin, worldMax, k, viewport) => {
    const a = -worldMin * k;
    const b = viewport - worldMax * k;
    return Math.min(Math.max(a, b), Math.max(Math.min(a, b), value));
  };
  const clampTransform = (t) => {
    const b = boundsRef.current;
    if (!b) return t;
    return { ...t, x: clampAxis(t.x, b.minX, b.maxX, t.k, widthRef.current), y: clampAxis(t.y, b.minY, b.maxY, t.k, heightRef.current) };
  };
  const toPoint = (clientX, clientY) => {
    const rect = containerRef.current.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  // Native, non-passive wheel and Safari gesture listeners (React's onWheel is
  // passive, which can't stop the browser zooming the whole page): see the long
  // note in NetworkGraph.jsx. Only Ctrl+scroll / a pinch zooms; an ordinary
  // scroll over the graph still scrolls the page.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const t = transformRef.current;
      const p = toPoint(e.clientX, e.clientY);
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, t.k * (1 + -e.deltaY * ZOOM_SENSITIVITY)));
      const worldX = (p.x - t.x) / t.k;
      const worldY = (p.y - t.y) / t.k;
      scheduleTransform(clampTransform({ x: p.x - worldX * k, y: p.y - worldY * k, k }));
      setTooltip(null);
    };
    const onGesture = (e) => e.preventDefault();
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGesture, { passive: false });
    el.addEventListener("gesturechange", onGesture, { passive: false });
    el.addEventListener("gestureend", onGesture, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGesture);
      el.removeEventListener("gesturechange", onGesture);
      el.removeEventListener("gestureend", onGesture);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleTransform]);

  const handlePointerDown = (e) => {
    const p = toPoint(e.clientX, e.clientY);
    dragState.current = { startX: p.x, startY: p.y, origin: { ...transformRef.current } };
    e.currentTarget.setPointerCapture(e.pointerId);
    setTooltip(null);
  };
  const handlePointerMove = (e) => {
    const drag = dragState.current;
    if (!drag) return;
    const p = toPoint(e.clientX, e.clientY);
    scheduleTransform(clampTransform({ ...drag.origin, x: drag.origin.x + p.x - drag.startX, y: drag.origin.y + p.y - drag.startY }));
  };
  const handlePointerUp = () => {
    dragState.current = null;
  };

  // A taxon's name shows only while the pointer is on its node, above it.
  const handleHover = useCallback((node, inQ, isLinked) => {
    if (!node) {
      setTooltip(null);
      return;
    }
    const t = transformRef.current;
    setTooltip({
      x: node.px * t.k + t.x,
      top: node.py * t.k + t.y - node.r * t.k * nodeScaleFor(t.k),
      bottom: node.py * t.k + t.y + node.r * t.k * nodeScaleFor(t.k),
      node,
      covered: inQ,
      linked: isLinked,
    });
  }, []);

  const noun = { phylum: "phyla", genus: "genera", species: "species" }[level];
  const fmt = (n) => n.toLocaleString("en-US");

  return (
    <div>
      <div className="taxon-graph-canvas" ref={containerRef} style={{ height: HEIGHT, touchAction: "none" }}>
        {drawing ? (
          <svg
            ref={svgRef}
            style={{ "--node-scale": nodeScaleFor(transform.k) }}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`Graph of ${noun} linked by shared spacers`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
          >
            <g ref={gRef} transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
              <GraphContent
                placed={drawing.placed}
                edges={edges}
                maxWeight={drawing.maxWeight}
                colorOf={colorOf}
                selected={selected}
                linked={linked}
                onHover={handleHover}
              />
            </g>
          </svg>
        ) : (
          <div className="bar-chart-empty" style={{ height: HEIGHT }}>
            {data ? `No ${noun} share at least ${fmt(minEdge)} spacers.` : ""}
          </div>
        )}

        <div className="graph-controls" onPointerDown={(e) => e.stopPropagation()}>
          <div className="color-toggle" role="group" aria-label="Show the graph of">
            {["phylum", "genus", "species"].map((opt) => (
              <button
                key={opt}
                type="button"
                className={`color-toggle-btn${level === opt ? " active" : ""}`}
                aria-pressed={level === opt}
                onClick={() => onLevelChange(opt)}
              >
                {opt === "phylum" ? "Phylum" : opt === "genus" ? "Genus" : "Species"}
              </button>
            ))}
          </div>
        </div>

        {drawing && (
          <div className="edge-slider" onPointerDown={(e) => e.stopPropagation()}>
            <input
              type="number"
              className="edge-slider-input"
              min={minEdge}
              max={maxWeight}
              value={minDraft}
              aria-label="Edges must have at least this many shared spacers (press Enter to apply)"
              title="Type a number and press Enter"
              onChange={(e) => setMinDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyMin(minDraft);
              }}
              onBlur={() => setMinDraft(String(minSpacers))}
            />
            <input
              type="range"
              className="edge-slider-range"
              min={minEdge}
              max={maxWeight}
              step={1}
              value={minSpacers}
              aria-label="Show only edges with at least this many shared spacers"
              onChange={(e) => applyMin(e.target.value)}
            />
            <span className="edge-slider-label">edges with &ge; {fmt(minSpacers)} spacers</span>
          </div>
        )}

        {tooltip && (
          <NodeTooltip
            x={tooltip.x}
            top={tooltip.top}
            bottom={tooltip.bottom}
            width={width}
            height={HEIGHT}
            label={tooltipLabel(tooltip.node, tooltip.covered, tooltip.linked, level === "phylum" ? 2 : 1)}
          />
        )}
      </div>
    </div>
  );
}

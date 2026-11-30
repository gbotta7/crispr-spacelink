"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { colorForOrg } from "../../lib/taxonColors.js";
import { useRouter } from "next/navigation";
import * as genomeCache from "../../lib/genomeCache.js";
import NodeTooltip from "./NodeTooltip.jsx";
import { layoutCache, computeNetworkLayout } from "../../lib/networkLayout.js";

// The network is drawn on a canvas: one bitmap that is redrawn with JavaScript, which stays fast with
// thousands of nodes and tens of thousands of edges. Hover and click are worked out from the pointer
// position (see hitTest).
const EDGE_LEVELS = 12; // edge widths are grouped in this many steps so each step is one stroke() call
const HIT_SLACK = 2; // px around a node that still counts as pointing at it

// Legend visible until 20 genera
export const LEGEND_MAX_ORGS = 20;

// How much empty margin to leave around the graph when auto-fitting it
// into view, and how much further out beyond a bare-minimum fit to zoom
const ZOOM_SENSITIVITY = 0.01;

// Shared zoom bounds
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 8;

// --- Semantic zoom ----------------------------------------------------------
// Up to k = 1 everything scales with the zoom exactly as before, so the
// overview looks the same. Beyond that, nodes and edges no longer grow in
// step with the zoom: nodes grow slowly (so they stop covering the edges and
// you can see what each edge connects), edges grow faster than nodes and
// become more opaque (so they read as lines you can follow, not hairlines).
// Exponent 1 = plain geometric zoom, 0 = constant size on screen.
const NODE_ZOOM_EXP = 0.35;
const EDGE_ZOOM_EXP = 0.6;
const EDGE_OPACITY_OVERVIEW = 0.55; // at k <= 1
const EDGE_OPACITY_ZOOMED = 0.9; // reached at k = EDGE_OPACITY_FULL_K
const EDGE_OPACITY_FULL_K = 4;

// How big a node / edge is on screen, relative to its size at k = 1.
const nodeScale = (k) => (k <= 1 ? k : Math.pow(k, NODE_ZOOM_EXP));
const edgeScale = (k) => (k <= 1 ? k : Math.pow(k, EDGE_ZOOM_EXP));

// Edges become more opaque as you zoom in.
function edgeOpacity(k) {
  const t = Math.min(1, Math.max(0, (k - 1) / (EDGE_OPACITY_FULL_K - 1)));
  return EDGE_OPACITY_OVERVIEW + (EDGE_OPACITY_ZOOMED - EDGE_OPACITY_OVERVIEW) * t;
}

const FIT_PADDING = 60;
const FIT_ZOOM_OUT_FACTOR = 0.99;

function computeFitTransform(nodesList, width, height) {
  if (nodesList.length === 0) return { x: 0, y: 0, k: 1 };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodesList) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const bboxWidth = Math.max(maxX - minX, 1);
  const bboxHeight = Math.max(maxY - minY, 1);
  const scaleX = (width - FIT_PADDING * 2) / bboxWidth;
  const scaleY = (height - FIT_PADDING * 2) / bboxHeight;
  // Only ever zoom OUT to fit, never in — a graph with just a couple of
  // nodes shouldn't get blown up to fill the whole viewport.
  const k = Math.min(scaleX, scaleY, 1) * FIT_ZOOM_OUT_FACTOR;
  // No lower limit here: a big network must fit whatever its size (MIN_ZOOM only limits the wheel,
  // and gives way to the fitted zoom, see minZoomRef).
  const clampedK = Math.min(MAX_ZOOM, k);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    k: clampedK,
    x: width / 2 - cx * clampedK,
    y: height / 2 - cy * clampedK,
  };
}

// Line width grows LINEARLY with the number of hits between two genomes:
// one hit is the thinnest line, the heaviest edge in the graph the thickest.
const EDGE_WIDTH_LIGHTEST = 1;
const EDGE_WIDTH_HEAVIEST = 6;

// What the canvas draws, prepared once per layout/colouring (not per frame): the nodes that have a
// position with their colour, and the edges grouped by width step as flat coordinate lists, lightest
// first so the heavy ones end up on top.
function prepareCanvasData(nodes, edges, positions, colorFor, colorBy) {
  const items = [];
  for (const n of nodes) {
    const p = positions[n.id];
    if (p) items.push({ node: n, id: n.id, x: p.x, y: p.y, color: colorFor(n[colorBy]) });
  }
  let maxWeight = 1;
  for (const e of edges) if (e.weight > maxWeight) maxWeight = e.weight;
  const buckets = Array.from({ length: EDGE_LEVELS }, () => []);
  for (const e of edges) {
    const a = positions[e.source];
    const b = positions[e.target];
    if (!a || !b) continue;
    const lv = maxWeight <= 1 ? 0 : Math.round(((e.weight - 1) / (maxWeight - 1)) * (EDGE_LEVELS - 1));
    buckets[lv].push(a.x, a.y, b.x, b.y);
  }
  const levels = buckets.map((arr, lv) => ({
    coords: Float32Array.from(arr),
    width: EDGE_WIDTH_LIGHTEST + (lv / (EDGE_LEVELS - 1)) * (EDGE_WIDTH_HEAVIEST - EDGE_WIDTH_LIGHTEST),
  }));
  // Nodes of one colour are filled together, one path per colour.
  const byColor = new Map();
  for (const it of items) {
    let list = byColor.get(it.color);
    if (!list) byColor.set(it.color, (list = []));
    list.push(it);
  }
  return { items, levels, byColor };
}

function drawCanvas(canvas, data, t, width, height, highlightId) {
  if (!width || !height) return;
  const ctx = canvas.getContext("2d");
  const dpr = canvas.width / width;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!data) return;
  const k = t.k;

  // Edges: world coordinates -> screen, skipping lines that are entirely outside the view.
  ctx.lineCap = "butt";
  ctx.strokeStyle = `rgba(170, 180, 183, ${edgeOpacity(k)})`;
  for (const { coords, width: w } of data.levels) {
    if (coords.length === 0) continue;
    ctx.lineWidth = w * edgeScale(k);
    ctx.beginPath();
    for (let i = 0; i < coords.length; i += 4) {
      const x1 = coords[i] * k + t.x, y1 = coords[i + 1] * k + t.y;
      const x2 = coords[i + 2] * k + t.x, y2 = coords[i + 3] * k + t.y;
      if ((x1 < 0 && x2 < 0) || (x1 > width && x2 > width) || (y1 < 0 && y2 < 0) || (y1 > height && y2 > height)) continue;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }

  // Nodes: same radius and outline rule as the SVG version.
  const r = NODE_R * nodeScale(k);
  const outline = Math.max(0.5, nodeScale(k));
  ctx.lineWidth = outline;
  ctx.strokeStyle = "#0a1213";
  for (const [color, list] of data.byColor) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const it of list) {
      const x = it.x * k + t.x, y = it.y * k + t.y;
      if (x < -r || x > width + r || y < -r || y > height + r) continue;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }

  // The genome under the pointer, or the one that was clicked, gets a ring.
  if (highlightId !== null && highlightId !== undefined) {
    const it = data.items.find((i) => i.id === highlightId);
    if (it) {
      const x = it.x * k + t.x, y = it.y * k + t.y;
      ctx.beginPath();
      ctx.arc(x, y, r + 2, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#0a1213";
      ctx.stroke();
    }
  }
}

// The layout itself (the precomputed files, the worker, and the cache of finished layouts, kept at module
// level so it survives leaving the page) lives in lib/networkLayout.js, so that it can be started when
// the website loads (lib/networkPreload.js), before this component exists. Here only the last measured
// width is kept (so the first render already fits to the right one).
let lastWidth = 800;

// What to use before the network has arrived. One shared array, not a fresh `[]`
// on every render: the layout effect below depends on `nodes`, and a new empty
// array each time made it re-run itself in a loop until React gave up on it.
const NODE_R = 6; // px, a node's radius before zoom
const NO_NODES = [];
const NO_EDGES = [];

// `colorByChoice` / `onColorByChange` are optional: the page keeps what the network is
// coloured by (genus or species), independently of the genus/species graph's level.
// `colors` is the page's colour map per level ({ genus: {name: colour}, species: {...} }),
// the same one the genus/species graph reads, so a taxon has one colour everywhere.
export default function NetworkGraph({ data, plasmidOnly = false, onPlasmidOnlyChange, colorByChoice: controlledChoice, onColorByChange, colors }) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(lastWidth);
  const height = 840;

  const nodes = data?.nodes ?? NO_NODES;
  const edges = data?.edges ?? NO_EDGES;

  const reusable = nodes.length > 0 ? layoutCache.get(nodes) : undefined;
  const [positions, setPositions] = useState(() => (reusable ? reusable.positions : {}));
  const [transform, setTransform] = useState(() =>
    reusable ? computeFitTransform(Object.values(reusable.positions), width, height) : { x: 0, y: 0, k: 1 }
  );
  const [tooltip, setTooltip] = useState(null);
  // A genome that was clicked: its label stays put (and can be selected or copied)
  // until you click it again, click empty space, press Escape, or the network changes.
  const [pinnedId, setPinnedId] = useState(null);
  const router = useRouter();
  const dragState = useRef(null); // { startX, startY, origin } — panning only, nodes are not draggable
  const canvasRef = useRef(null);
  const canvasDataRef = useRef(null); // what drawCanvas draws (see prepareCanvasData)
  const hoverIdRef = useRef(null); // the genome under the pointer (canvas only)
  const pinnedIdRef = useRef(null);
  const drawRafRef = useRef(null);
  const sizeRef = useRef({ width, height });
  const minZoomRef = useRef(MIN_ZOOM);

  // wheel events can fire far faster than the screen repaints, and routing
  // every single one through setState would force React to re-render.
  // React state is still updated too, just coalesced to at most once per animation frame.

  const transformRef = useRef(transform);
  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  // One redraw per animation frame, however many wheel/pointer events came in.
  const scheduleDraw = () => {
    if (drawRafRef.current !== null) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width: w, height: h } = sizeRef.current;
      const highlight = pinnedIdRef.current ?? hoverIdRef.current;
      drawCanvas(canvas, canvasDataRef.current, transformRef.current, w, h, highlight);
    });
  };

  const rafIdRef = useRef(null);
  // Pan/zoom: the canvas is redrawn straight away (once per frame); React state follows one frame later,
  // for what is placed from it (the pinned label).
  const scheduleTransform = (next) => {
    transformRef.current = next;
    scheduleDraw();
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        setTransform(transformRef.current);
      });
    }
  };
  useEffect(() => {
    return () => {
      // Reset the refs too: in development React mounts, unmounts and remounts a component once
      // (Strict Mode). A frame that was cancelled here but still held in its ref would make
      // scheduleDraw think a redraw is already pending, and nothing would ever be drawn.
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
      if (drawRafRef.current !== null) cancelAnimationFrame(drawRafRef.current);
      drawRafRef.current = null;
    };
  }, []);

  const handleHover = useCallback((node, p) => {
    if (!node || !p) {
      setTooltip(null);
      return;
    }
    const t = transformRef.current;
    // The node's centre and its top and bottom edges on screen (it grows with the zoom),
    // so the tooltip can sit clear of the node on whichever side has room.
    const r = NODE_R * nodeScale(t.k); // on-screen radius (no longer simply NODE_R * k)
    const cy = p.y * t.k + t.y;
    setTooltip({ x: p.x * t.k + t.x, top: cy - r, bottom: cy + r, node });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      // Remember only a real width: when the page is left the container is
      // removed and reports 0 one last time, which must not become the width
      // the next visit starts from (it would make the saved layout look unusable).
      if (w > 0) lastWidth = w;
      setWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Lay the network out whenever the node/edge set changes (new query filter, fresh network fetch).
  // The layout is worked out in a fixed coordinate space, not for the current panel size, so changing
  // the panel (full screen, resizing the window) never recomputes it: only the fit below follows.
  useEffect(() => {
    if (nodes.length === 0) {
      setPositions({});
      return;
    }

    const cachedLayout = layoutCache.get(nodes);
    if (cachedLayout) {
      setPositions(cachedLayout.positions);
      return;
    }

    // Nothing renders while the layout is being computed: only the settled result is shown.
    setPositions({});

    let cancelled = false;
    computeNetworkLayout(data)
      .then((result) => {
        if (!cancelled) setPositions(result);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data, nodes, edges]);

  // Fit the layout into the panel: when a layout arrives and whenever the panel's width changes
  // (full screen, window resize). This only moves the camera; nothing is recomputed.
  useEffect(() => {
    if (Object.keys(positions).length === 0) return;
    const fit = computeFitTransform(Object.values(positions), width, height);
    transformRef.current = fit;
    minZoomRef.current = Math.min(MIN_ZOOM, fit.k); // zooming out never goes beyond the fitted view
    setTransform(fit);
    scheduleDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, width]);

  const orgList = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.genus).filter((o) => o && o !== "unknown"))).sort(),
    [nodes]
  );
  const phylumList = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.phylum).filter((o) => o && o !== "unknown"))).sort(),
    [nodes]
  );
  const speciesList = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.species).filter((o) => o && o !== "unknown"))).sort(),
    [nodes]
  );

  // Species coloring is always available (when the graph has species at all):
  // every species has a colour of its own, whatever the number of them. Only the
  // legend is dropped when there are too many entries to read (see LEGEND_MAX_ORGS).
  const hasSpecies = speciesList.length > 0;
  const [localChoice, setLocalChoice] = useState("genus");
  const colorByChoice = controlledChoice ?? localChoice;
  const setColorByChoice = onColorByChange ?? setLocalChoice;
  const colorBy = hasSpecies ? colorByChoice : "genus";
  const colorList = colorBy === "species" ? speciesList : colorBy === "phylum" ? phylumList : orgList; // what is shown: the legend lists these
  // A taxon's colour never depends on what is on screen, so a query does not
  // recolour anything: the page's map (the same one the genus/species graph reads)
  // or, without one, the server's fixed order.
  const colorOrder = data?.color_order?.[colorBy] ?? colorList;
  const colorMap = colors?.[colorBy];
  const colorFor = useMemo(
    () => (name) => colorMap?.[name] ?? colorForOrg(name, colorOrder),
    [colorMap, colorOrder]
  );
  const colorLabel = colorBy === "species" ? "species" : colorBy === "phylum" ? "phyla" : "genera";

  const PAN_PADDING = 40;
  const graphBounds = useMemo(() => {
    const ids = Object.keys(positions);
    if (ids.length === 0) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const id of ids) {
      const p = positions[id];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return {
      minX: minX - PAN_PADDING,
      maxX: maxX + PAN_PADDING,
      minY: minY - PAN_PADDING,
      maxY: maxY + PAN_PADDING,
    };
  }, [positions]);

  const graphBoundsRef = useRef(graphBounds);
  useEffect(() => {
    graphBoundsRef.current = graphBounds;
  }, [graphBounds]);

  const widthRef = useRef(width);
  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  const clampAxis = (value, worldMin, worldMax, k, viewportSize) => {
    const a = -worldMin * k;
    const b = viewportSize - worldMax * k;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return Math.min(hi, Math.max(lo, value));
  };

  const clampTransform = (t, bounds, viewportWidth) => {
    if (!bounds) return t;
    return {
      ...t,
      x: clampAxis(t.x, bounds.minX, bounds.maxX, t.k, viewportWidth),
      y: clampAxis(t.y, bounds.minY, bounds.maxY, t.k, height),
    };
  };

  const toLocalPoint = (clientX, clientY) => {
    const rect = containerRef.current.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  // Native (non-passive) wheel + Safari gesture listeners.
  //
  // React's onWheel prop attaches the DOM listener as PASSIVE by default.
  // A passive listener is not allowed to call preventDefault() — the call
  // is silently ignored — so ctrl+wheel / pinch-to-zoom kept reaching the
  // browser and zooming the whole page underneath the graph's own zoom,
  // no matter what the handler did. Attaching the listener manually with
  // { passive: false } is required to actually suppress the browser zoom
  // in Chrome/Firefox/Edge.
  //
  // Safari is a separate case: its native pinch-to-zoom is driven by the
  // older, Safari-only gesturestart/gesturechange/gestureend events, NOT
  // solely by a cancellable `wheel` event the way Chrome/Firefox model
  // it. preventDefault() on `wheel` alone does nothing to stop Safari's
  // own page zoom — that's what was still happening ("the whole browser
  // page zooms too, at the same time as the graph"). Blocking those
  // gesture events too closes that gap.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e) => {
      // Trackpads report both pinch-to-zoom and plain two-finger scroll
      // as `wheel` events — the only distinguishing signal browsers give
      // is `ctrlKey`, which is set to true specifically for a pinch
      // gesture (and for an actual Ctrl+scroll on a mouse). Without this
      // check, an ordinary two-finger scroll over the graph would zoom
      // it instead of just scrolling past it like any other element.
      if (!e.ctrlKey) return;
      e.preventDefault();

      const t = transformRef.current;
      const p = toLocalPoint(e.clientX, e.clientY);
      const delta = -e.deltaY * ZOOM_SENSITIVITY;
      const k = Math.min(MAX_ZOOM, Math.max(minZoomRef.current, t.k * (1 + delta)));

      const worldX = (p.x - t.x) / t.k;
      const worldY = (p.y - t.y) / t.k;
      const next = clampTransform(
        { x: p.x - worldX * k, y: p.y - worldY * k, k },
        graphBoundsRef.current,
        widthRef.current
      );
      scheduleTransform(next);
    };

    // Safari fires these in addition to (not instead of) wheel events
    // for a trackpad pinch. preventDefault on each is required to stop
    // Safari's own native page-zoom; other browsers simply never fire
    // these events, so this is a no-op for them.
    const onGesture = (e) => {
      e.preventDefault();
    };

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
  }, []);

  // --- canvas: prepared data, size, redraw, and finding the genome under the pointer ---------------
  useEffect(() => {
    canvasDataRef.current = nodes.length > 0 ? prepareCanvasData(nodes, edges, positions, colorFor, colorBy) : null;
    scheduleDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, positions, colorFor, colorBy]);

  useEffect(() => {
    sizeRef.current = { width, height };
    const canvas = canvasRef.current;
    if (canvas) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      scheduleDraw();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, nodes.length]);

  useEffect(() => {
    pinnedIdRef.current = pinnedId;
    scheduleDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinnedId]);

  // The top-most genome whose disc contains the point (client coordinates), or null.
  const hitTest = (clientX, clientY) => {
    const data = canvasDataRef.current;
    if (!data || !containerRef.current) return null;
    const p = toLocalPoint(clientX, clientY);
    const t = transformRef.current;
    const r = NODE_R * nodeScale(t.k) + HIT_SLACK;
    const r2 = r * r;
    const items = data.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const dx = it.x * t.k + t.x - p.x;
      const dy = it.y * t.k + t.y - p.y;
      if (dx * dx + dy * dy <= r2) return it;
    }
    return null;
  };

  const handlePointerDownBackground = (e) => {
    const p = toLocalPoint(e.clientX, e.clientY);
    dragState.current = {
      startX: p.x,
      startY: p.y,
      origin: { ...transform },
      clientX: e.clientX,
      clientY: e.clientY,
      downId: hitTest(e.clientX, e.clientY)?.id ?? null, // the genome the press started on, if any
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e) => {
    const drag = dragState.current;
    if (!drag) {
      // Not dragging: the tooltip follows whichever genome is under the pointer.
      const hit = hitTest(e.clientX, e.clientY);
      const id = hit ? hit.id : null;
      if (id !== hoverIdRef.current) {
        hoverIdRef.current = id;
        if (hit) handleHover(hit.node, { x: hit.x, y: hit.y });
        else handleHover(null, null);
        scheduleDraw();
      }
      return;
    }
    if (hoverIdRef.current !== null) {
      hoverIdRef.current = null; // panning: no tooltip
      handleHover(null, null);
    }
    const p = toLocalPoint(e.clientX, e.clientY);
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    const next = clampTransform({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy }, graphBounds, width);
    scheduleTransform(next);
  };

  const handlePointerUp = () => {
    dragState.current = null;
    if (hoverIdRef.current !== null) {
      hoverIdRef.current = null;
      handleHover(null, null);
      scheduleDraw();
    }
  };

  // Releasing the button: if the pointer hardly moved it was a click, not a pan.
  // (The press is handled by the canvas, which captures the pointer, so the click is
  // worked out here from where the press started.)
  const handlePointerRelease = (e) => {
    const drag = dragState.current;
    dragState.current = null;
    if (!drag) return;
    const moved = Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY);
    if (moved > 4) return; // it was a pan
    setPinnedId((current) => (drag.downId && drag.downId !== current ? drag.downId : null));
  };

  // Escape lets go of the pinned label; so does a new network.
  useEffect(() => {
    if (pinnedId === null) return;
    const onKey = (e) => e.key === "Escape" && setPinnedId(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pinnedId]);
  useEffect(() => setPinnedId(null), [nodes]);

  // Where the pinned label goes, from the CURRENT pan/zoom so it follows its node.
  const pinned = useMemo(() => {
    if (pinnedId === null) return null;
    const node = nodes.find((n) => n.id === pinnedId);
    const p = positions[pinnedId];
    if (!node || !p) return null;
    const r = NODE_R * nodeScale(transform.k);
    const cy = p.y * transform.k + transform.y;
    return { x: p.x * transform.k + transform.x, top: cy - r, bottom: cy + r, node };
  }, [pinnedId, nodes, positions, transform]);
  const shownTip = pinned ?? tooltip;

  // Opens the genome browser on this genome. The genome page remembers its selection
  // in lib/genomeCache.js (it outlives the page), so that is set first: the address
  // alone would be ignored if the genome page has already been visited in this session.
  const openInGenomeBrowser = (node) => {
    genomeCache.ui.species = node.species ?? "";
    genomeCache.ui.fname = node.id;
    genomeCache.ui.contigId = null;
    const params = new URLSearchParams({ fname: node.id });
    if (node.species) params.set("species", node.species);
    router.push(`/genome?${params.toString()}`);
  };

  return (
    <>
      <div className="network-canvas-wrap" ref={containerRef} style={{ height, touchAction: "none" }}>
        {nodes.length === 0 ? (
          <div className="empty-note">
            {plasmidOnly
              ? "No connected genomes to display. None of the spacer hits in the current selection land on a plasmid."
              : "No connected genomes to display. Every match had zero spacer-hit edges, or nothing matched yet."}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className="network-canvas"
            role="img"
            aria-label="Network of genomes linked by spacer hits"
            style={{ width: "100%", height, cursor: "default" }} // the normal arrow, never the hand
            onPointerDown={handlePointerDownBackground}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerRelease}
            onPointerLeave={handlePointerUp}
          />
        )}
        {/* Controls stack top-left. The container is always rendered (the
            plasmid toggle must stay reachable even when the plasmid-only
            graph is empty, otherwise there'd be no way back); only the
            color toggle needs nodes to be meaningful. */}
        <div className="graph-controls" onPointerDown={(e) => e.stopPropagation()}>
          {nodes.length > 0 && (
            <div className="color-toggle" role="group" aria-label="Color nodes by phylum, genus or species">
              {["phylum", "genus", "species"].map((opt) => {
                const disabled = opt === "species" && !hasSpecies;
                return (
                  <button
                    key={opt}
                    type="button"
                    className={`color-toggle-btn${colorBy === opt ? " active" : ""}`}
                    aria-pressed={colorBy === opt}
                    disabled={disabled}
                    title={disabled ? "No species to color by in this graph" : undefined}
                    onClick={() => setColorByChoice(opt)}
                  >
                    {opt === "phylum" ? "Phylum" : opt === "genus" ? "Genus" : "Species"}
                  </button>
                );
              })}
            </div>
          )}
          {onPlasmidOnlyChange && (
            <div className="color-toggle" role="group" aria-label="Which contigs the spacer hits land on">
              {[
                { value: false, label: "All contigs", title: "Show spacer hits on any contig" },
                { value: true, label: "Plasmids", title: "Show only spacer hits that land on plasmid contigs" },
              ].map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`color-toggle-btn${plasmidOnly === opt.value ? " active" : ""}`}
                  aria-pressed={plasmidOnly === opt.value}
                  title={opt.title}
                  onClick={() => onPlasmidOnlyChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {shownTip && (
          <NodeTooltip
            x={shownTip.x}
            top={shownTip.top}
            bottom={shownTip.bottom}
            width={width}
            height={height}
            label={`${shownTip.node.id} · ${shownTip.node.species}`}
            pinned={pinned !== null}
            action={{
              label: "View in genome browser",
              onClick: () => openInGenomeBrowser(shownTip.node),
            }}
          />
        )}
      </div>
      {colorList.length > 0 && colorList.length <= LEGEND_MAX_ORGS && (
        <div className="legend">
          {colorList.map((item) => (
            <span className="legend-item" key={item}>
              <span className="legend-swatch" style={{ background: colorFor(item) }} />
              {item}
            </span>
          ))}
        </div>
      )}
      {colorList.length > LEGEND_MAX_ORGS && (
        <p className="panel-caption" style={{ marginTop: 10, marginBottom: 0 }}>
          {colorList.length} {colorLabel} in the graph (legend hidden for more than {LEGEND_MAX_ORGS} {colorLabel})
        </p>
      )}
    </>
  );
}

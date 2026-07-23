"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

const PALETTE = [
  "#ae2929", "#29ae4f", "#7629ae", "#ae9d29", "#2997ae", "#ae2971",
  "#4aae29", "#2e29ae", "#ae5529", "#29ae7c", "#a329ae", "#92ae29",
  "#296bae", "#ae2944", "#29ae34", "#5b29ae", "#ae8229", "#29aea8",
  "#ae298c", "#65ae29", "#293eae", "#ae3a29", "#29ae60", "#8729ae",
];

// Beyond the curated list, generate colors indefinitely for many genera
const GOLDEN_ANGLE = 137.508;

function colorForOrg(org, orgList) {
  const idx = orgList.indexOf(org);
  if (idx === -1) return "#8a9598";
  if (idx < PALETTE.length) return PALETTE[idx];
  const hue = (idx * GOLDEN_ANGLE) % 360;
  return `hsl(${hue.toFixed(1)}, 62%, 42%)`;
}

// Legend visible until 20 genera
const LEGEND_MAX_ORGS = 20;

// How much empty margin to leave around the graph when auto-fitting it
// into view, and how much further out beyond a bare-minimum fit to zoom
const ZOOM_SENSITIVITY = 0.01;

// Shared zoom bounds
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 4;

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
  const clampedK = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    k: clampedK,
    x: width / 2 - cx * clampedK,
    y: height / 2 - cy * clampedK,
  };
}

// It only re-renders for what actually should cause it to: a fresh layout (new positions) or a new dataset (new nodes/edges).
// It does not re-render on every zoom, wheel interaction.
const GraphContent = memo(function GraphContent({ nodes, edges, positions, orgList, onHover }) {
  return (
    <>
      <g stroke="#aab4b7" strokeWidth={1} pointerEvents="none">
        {edges.map((e, i) => {
          const s = positions[e.source];
          const t = positions[e.target];
          if (!s || !t) return null;
          return <line key={i} x1={s.x} y1={s.y} x2={t.x} y2={t.y} opacity={0.55} />;
        })}
      </g>
      <g>
        {nodes.map((n) => {
          const p = positions[n.id];
          if (!p) return null;
          const color = colorForOrg(n.genus, orgList);
          return (
            <circle
              key={n.id}
              cx={p.x}
              cy={p.y}
              r={6}
              fill={color}
              stroke="#0a1213"
              strokeWidth={1}
              style={{ cursor: "default" }}
              onMouseEnter={() => onHover(n, p)}
              onMouseLeave={() => onHover(null, null)}
            />
          );
        })}
      </g>
    </>
  );
});

export default function NetworkGraph({ data }) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(800);
  const height = 760;

  const nodes = data?.nodes ?? [];
  const edges = data?.edges ?? [];

  const [positions, setPositions] = useState({});
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const [tooltip, setTooltip] = useState(null);
  const dragState = useRef(null); // { startX, startY, origin } — panning only, nodes are not draggable

  // wheel events can fire far faster than the screen repaints, and routing
  // every single one through setState would force React to re-render.
  // React state is still updated too, just coalesced to at most once per animation frame.
  const gRef = useRef(null);

  const transformRef = useRef(transform);
  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  const rafIdRef = useRef(null);
  const scheduleTransform = (next) => {
    transformRef.current = next;
    if (gRef.current) {
      gRef.current.setAttribute("transform", `translate(${next.x} ${next.y}) scale(${next.k})`);
    }
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        setTransform(transformRef.current);
      });
    }
  };
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  const handleHover = useCallback((node, p) => {
    if (!node || !p) {
      setTooltip(null);
      return;
    }
    const t = transformRef.current;
    setTooltip({ x: p.x * t.k + t.x, y: p.y * t.k + t.y, node });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setWidth(entries[0].contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Recompute layout whenever the node/edge set changes (new query filter,
  // fresh network fetch).
  useEffect(() => {
    if (nodes.length === 0) {
      setPositions({});
      return;
    }

    // Nothing renders while the layout is being computed, fully-settled
    // result, already fit to view. No intermediate frames to show.
    setPositions({});

    let cancelled = false;
    const worker = new Worker(new URL("./forceWorker.js", import.meta.url));

    worker.onmessage = (e) => {
      if (cancelled) return;
      const { positions } = e.data;
      const posArray = Object.values(positions);
      setTransform(computeFitTransform(posArray, width, height));
      setPositions(positions);
      worker.terminate();
    };

    worker.postMessage({
      nodes: nodes.map((n) => ({ id: n.id })),
      edges: edges.map((e) => ({ source: e.source, target: e.target })),
      width,
      height,
    });

    return () => {
      cancelled = true;
      worker.terminate();
    };
  }, [nodes, edges, width]);

  const orgList = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.genus).filter((o) => o && o !== "unknown"))).sort(),
    [nodes]
  );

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

  const toSvgPoint = (clientX, clientY) => {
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
      const p = toSvgPoint(e.clientX, e.clientY);
      const delta = -e.deltaY * ZOOM_SENSITIVITY;
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, t.k * (1 + delta)));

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

  const handlePointerDownBackground = (e) => {
    const p = toSvgPoint(e.clientX, e.clientY);
    dragState.current = { startX: p.x, startY: p.y, origin: { ...transform } };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e) => {
    const drag = dragState.current;
    if (!drag) {
      return;
    }
    const p = toSvgPoint(e.clientX, e.clientY);
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    const next = clampTransform({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy }, graphBounds, width);
    scheduleTransform(next);
  };

  const handlePointerUp = () => {
    dragState.current = null;
  };

  return (
    <>
      <div className="network-canvas-wrap" ref={containerRef} style={{ height, touchAction: "none" }}>
        {nodes.length === 0 ? (
          <div className="empty-note">
            No connected genomes to display. Every match had zero spacer-hit edges, or nothing matched yet.
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            onPointerDown={handlePointerDownBackground}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
          >
            <g ref={gRef} className="graph-viewport" transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
              <GraphContent nodes={nodes} edges={edges} positions={positions} orgList={orgList} onHover={handleHover} />
            </g>
          </svg>
        )}
        {tooltip && (
          <div className="node-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
            {tooltip.node.id} · {tooltip.node.species}
          </div>
        )}
      </div>
      {orgList.length > 0 && orgList.length <= LEGEND_MAX_ORGS && (
        <div className="legend">
          {orgList.map((org) => (
            <span className="legend-item" key={org}>
              <span className="legend-swatch" style={{ background: colorForOrg(org, orgList) }} />
              {org}
            </span>
          ))}
        </div>
      )}
      {orgList.length > LEGEND_MAX_ORGS && (
        <p className="panel-caption" style={{ marginTop: 10, marginBottom: 0 }}>
          {orgList.length} genera in the graph (legend hidden for more than {LEGEND_MAX_ORGS} genera)
        </p>
      )}
    </>
  );
}

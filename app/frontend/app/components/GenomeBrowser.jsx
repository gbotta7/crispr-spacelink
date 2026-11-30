"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import * as genomeCache from "../../lib/genomeCache.js";
import GenomeGini from "./GenomeGini.jsx";

/**
 * An IGV-style view of one contig: a contig ideogram with the current
 * window boxed in red, a ruler, and a stack of tracks, each with its name
 * in a gutter on the left --
 *
 *   Spacer hit coverage   how many spacer hits overlap each position
 *   Spacer hits           every hit as its own arrow, packed into rows
 *                         and coloured by strand (shown when zoomed in)
 *   Annotations           genes/features as strand arrows, with names
 *   CRISPR arrays         each array as a line coloured by its CRISPR-Cas type
 *                         (two lines if it has two types), with its spacers
 *                         (black triangles) and repeats (white squares) on top
 *                         (shown when zoomed in)
 *   Cas genes             the contig's cas genes (gff_table.is_cas = 1) as
 *                         dark-red arrows; Acr/Aca genes
 *                         (gff_table.is_acr = 1) stay in the track they
 *                         belong to but are drawn in bright green
 *
 * Interaction follows IGV: drag to pan, double-click to zoom in, drag the
 * ruler to zoom to a region (or click it to centre there), +/- buttons and a
 * zoom slider, a locus box that takes "contig:start-end" or a gene name,
 * pinch / Ctrl+scroll to zoom, arrow keys to pan, and a click on any hit or
 * gene opens a details popup.
 */

// --- geometry ---------------------------------------------------------------
const GUTTER = 150; // width of the track-name panel
const PAD_RIGHT = 14;
const IDEO_H = 50;
const RULER_H = 54;
const COVERAGE_H = 96;
const TRACK_PAD = 8;
const HIT_ROW_H = 9;
const HIT_ROW_GAP = 3;
const HIT_MAX_ROWS = 22;
const GENE_ROW_H = 14;
const GENE_LABEL_H = 14;
const GENE_ROW_GAP = 3;
const GENE_MAX_ROWS = 5;
const MESSAGE_TRACK_H = 52; // height of a track that only shows "zoom in to see..."
const ARRAY_TRACK_H = 52;
const ARRAY_SPACER_H = 14; // spacer triangles
const ARRAY_REPEAT_SIZE = 9; // repeat squares: a fixed size, whatever the zoom

// IGV hides read-level and feature-level detail until you are zoomed in
// far enough; the same here, so a whole-chromosome view stays fast and legible.
const HITS_VISIBLE_SPAN = 100_000;
const GENES_VISIBLE_SPAN = 500_000;
const ARRAY_DETAIL_SPAN = 30_000; // below this, an array shows its spacers and repeats; above, just a bar

const MIN_WINDOW = 40; // never zoom in past a 40 bp window
const FONT = "JetBrains Mono, monospace";

// Strand colours borrow IGV's read colours (forward pink, reverse blue).
const STRAND_COLOR = { "+": "#e58f8f", "-": "#8d8fd4", ".": "#aeb6bb" };
const STRAND_NAME = { "+": "forward (+)", "-": "reverse (-)", ".": "unknown" };
const COVERAGE_COLOR = "#3E7CB1";
const ARRAY_COLOR = "#B8860B"; // dark yellow
const ARRAY_SPACER_COLOR = "#000";
const ARRAY_REPEAT_FILL = "#fff";
const ARRAY_REPEAT_STROKE = "#333";
const CAS_COLOR = "#8B0000"; // dark red
const CAS_MAX_ROWS = 3;

// A cas gene is a feature the database build flagged is_cas = 1 (see build_gff_table.py).
const isCasFeature = (f) => f.is_cas === 1;

// An Acr/Aca gene is a feature the database build flagged is_acr = 1. It keeps
// its place in whichever track it falls in, but is drawn in its own colour.
const ACR_ACA_COLOR = "#4ADE80"; // light, bright green
const isAcrFeature = (f) => f.is_acr === 1;

// An array is coloured by the main CRISPR-Cas type in its array_type (see
// build_spacers_table.py): subtypes share their type's colour, so "I-E" and "I-F" are
// both type I. An array with two types ("I-F+III-B") gets one line per type. Arrays
// with no type ("isolated", "unclassified_cas") keep ARRAY_COLOR.
const ARRAY_TYPE_COLORS = {
  I: "#1f77b4", // blue
  II: "#7b3294", // purple
  III: "#00a6a6", // teal
  IV: "#e7298a", // magenta
  V: "#66a61e", // lime green
  VI: "#f28e2b", // orange
};
const ARRAY_TYPES = Object.keys(ARRAY_TYPE_COLORS);
// "I-F+III-B" -> ["I", "III"]: the main type of each part, once each.
const arrayMainTypes = (arrayType) => {
  const out = [];
  for (const part of (arrayType || "").split("+")) {
    const main = part.split("-")[0];
    if (ARRAY_TYPES.includes(main) && !out.includes(main)) out.push(main);
  }
  return out;
};
const arrayColors = (arrayType) => {
  const types = arrayMainTypes(arrayType);
  return types.length ? types.map((t) => ARRAY_TYPE_COLORS[t]) : [ARRAY_COLOR];
};

// feature_type (lowercased) -> colour; unknown types still show up, in grey.
const FEATURE_COLORS = {
  cds: "#0C447C",
  gene: "#2E7D5B",
  mrna: "#3E7CB1",
  trna: "#B1740F",
  rrna: "#8A4B08",
  ncrna: "#A8632A",
  pseudogene: "#6B7280",
  repeat_region: "#9B3B3B",
  mobile_element: "#B23A3A",
};
const DEFAULT_FEATURE_COLOR = "#5B6570";
const featureColor = (type) => (type && FEATURE_COLORS[type.toLowerCase()]) || DEFAULT_FEATURE_COLOR;

// --- formatting & parsing ---------------------------------------------------
const formatCoord = (n) => Math.round(n).toLocaleString("en-US");
const trimNum = (n) => Number(n.toFixed(3)).toString();

function formatSpan(span) {
  if (span >= 1_000_000) return `${trimNum(span / 1_000_000)} Mb`;
  if (span >= 1_000) return `${trimNum(span / 1_000)} kb`;
  return `${Math.round(span)} bp`;
}

function formatTick(value, step) {
  if (value === 0) return "0";
  if (step >= 1_000_000) return `${trimNum(value / 1_000_000)} Mb`;
  if (step >= 1_000) return `${trimNum(value / 1_000)} kb`;
  return `${formatCoord(value)} bp`;
}

function niceStep(raw) {
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  for (const m of [1, 2, 5, 10]) if (m * magnitude >= raw) return m * magnitude;
  return 10 * magnitude;
}

// "12000-45000", "12,000 - 45,000", "12kb-45kb", "contig:12000-45000", a single point...
function parseLocus(text, length) {
  const afterContig = text.includes(":") ? text.slice(text.lastIndexOf(":") + 1) : text;
  const cleaned = afterContig.trim().toLowerCase().replace(/,/g, "");
  const parts = cleaned.split(/[-\u2013]+/).filter(Boolean);
  const toNum = (s) => {
    const m = s.trim().match(/^([\d.]+)\s*(kb|k|mb|m)?$/);
    if (!m) return null;
    let v = parseFloat(m[1]);
    if (Number.isNaN(v)) return null;
    if (m[2] === "kb" || m[2] === "k") v *= 1_000;
    if (m[2] === "mb" || m[2] === "m") v *= 1_000_000;
    return v;
  };
  if (parts.length === 1) {
    const center = toNum(parts[0]);
    if (center == null) return null;
    const half = Math.max(MIN_WINDOW, 200) / 2;
    return [Math.max(0, center - half), Math.min(length, center + half)];
  }
  if (parts.length >= 2) {
    const a = toNum(parts[0]);
    const b = toNum(parts[1]);
    if (a == null || b == null) return null;
    return [Math.max(0, Math.min(a, b)), Math.min(length, Math.max(a, b))];
  }
  return null;
}

// --- packing & glyphs -------------------------------------------------------
// Lays intervals (sorted by start) out in rows, opening a new row only when
// two would collide on screen. Anything that would need more than maxRows is
// counted in `hidden` rather than drawn.
function packIntervals(items, viewStart, viewEnd, innerWidth, minGapPx, maxRows) {
  const span = Math.max(1, viewEnd - viewStart);
  const toPx = (bp) => ((bp - viewStart) / span) * innerWidth;
  const rowEnds = [];
  const placed = [];
  let hidden = 0;
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (it.end < viewStart || it.start > viewEnd) continue;
    const x0 = toPx(Math.max(it.start, viewStart));
    const x1 = Math.max(toPx(Math.min(it.end, viewEnd)), x0 + 2);
    let row = rowEnds.findIndex((end) => end + minGapPx <= x0);
    if (row === -1) {
      if (rowEnds.length >= maxRows) {
        hidden += 1;
        continue;
      }
      row = rowEnds.length;
      rowEnds.push(x1);
    } else {
      rowEnds[row] = x1;
    }
    placed.push({ idx, x0, x1, row });
  }
  return { placed, rowCount: rowEnds.length, hidden };
}

// An arrow pointing the way the feature runs; a plain box when the strand is
// unknown or the shape is too narrow for a tip.
function Glyph({ x0, x1, y, h, strand, fill, className, selected, onClick }) {
  const w = x1 - x0;
  const dir = strand === "+" || strand === "-" ? strand : ".";
  const common = { fill, className, onClick, stroke: selected ? "#111" : undefined, strokeWidth: selected ? 1.5 : undefined };
  if (dir === "." || w < 5) {
    return <rect x={x0} y={y} width={Math.max(w, 1.5)} height={h} {...common} />;
  }
  const tip = Math.min(h * 0.55, w * 0.6);
  const points =
    dir === "+"
      ? `${x0},${y} ${x1 - tip},${y} ${x1},${y + h / 2} ${x1 - tip},${y + h} ${x0},${y + h}`
      : `${x1},${y} ${x0 + tip},${y} ${x0},${y + h / 2} ${x0 + tip},${y + h} ${x1},${y + h}`;
  return <polygon points={points} {...common} />;
}

// --- track layers (memoised: they don't redraw while the cursor moves) ------
const CoverageLayer = memo(function CoverageLayer({ bars, binW, top, height, max }) {
  const innerTop = top + 16;
  const innerH = height - 16 - 6;
  return (
    <g>
      {bars.map(([i, c]) => {
        const h = (c / max) * innerH;
        return <rect key={i} x={i * binW} y={innerTop + innerH - h} width={binW + 0.4} height={h} fill={COVERAGE_COLOR} />;
      })}
    </g>
  );
});

// A small circular arrow (an open ring with an arrowhead), drawn in white
// inside the auto-hits that were found (auto = 1).
function AutoMark({ cx, cy, r = 2.3 }) {
  const t0 = (-60 * Math.PI) / 180; // the ring starts here and runs clockwise...
  const t1 = (210 * Math.PI) / 180; // ...to here, where the arrowhead sits
  const pt = (t) => [cx + r * Math.cos(t), cy + r * Math.sin(t)];
  const [x0, y0] = pt(t0);
  const [x1, y1] = pt(t1);
  const tang = [-Math.sin(t1), Math.cos(t1)]; // clockwise direction at the end of the ring
  const norm = [Math.cos(t1), Math.sin(t1)];
  const tip = [x1 + tang[0] * 2, y1 + tang[1] * 2];
  const b1 = [x1 + norm[0] * 1.5, y1 + norm[1] * 1.5];
  const b2 = [x1 - norm[0] * 1.5, y1 - norm[1] * 1.5];
  return (
    <g pointerEvents="none">
      <path d={`M${x0},${y0} A${r},${r} 0 1 1 ${x1},${y1}`} fill="none" stroke="#fff" strokeWidth={1} />
      <polygon points={`${tip[0]},${tip[1]} ${b1[0]},${b1[1]} ${b2[0]},${b2[1]}`} fill="#fff" />
    </g>
  );
}

const HitsLayer = memo(function HitsLayer({ hits, placed, top, selectedKey, onSelect }) {
  return (
    <g>
      {placed.map(({ idx, x0, x1, row }) => {
        const h = hits[idx];
        const key = `h${idx}`;
        const y = top + TRACK_PAD + row * (HIT_ROW_H + HIT_ROW_GAP);
        return (
          <g key={key}>
            <Glyph
              x0={x0}
              x1={x1}
              y={y}
              h={HIT_ROW_H}
              strand={h.strand}
              fill={STRAND_COLOR[h.strand] || STRAND_COLOR["."]}
              className="igv-feature"
              selected={selectedKey === key}
              onClick={(evt) => onSelect(evt, "hit", h, key)}
            />
            {h.auto === 1 && x1 - x0 >= 16 && <AutoMark cx={(x0 + x1) / 2} cy={y + HIT_ROW_H / 2} />}
          </g>
        );
      })}
    </g>
  );
});

// Also draws the cas genes (in the Cas genes track): there `kind` is "cas",
// `fixedColor` overrides the per-feature-type colour, and keys get their own
// prefix so a selected cas gene never lights up an annotation, or vice versa.
// In either track, Acr/Aca genes are drawn in ACR_ACA_COLOR.
const GenesLayer = memo(function GenesLayer({ features, placed, top, selectedKey, onSelect, kind = "feature", keyPrefix = "f", fixedColor }) {
  const rowStride = GENE_ROW_H + GENE_LABEL_H + GENE_ROW_GAP;
  const labelEnds = []; // right edge of the last label drawn in each row
  return (
    <g>
      {placed.map(({ idx, x0, x1, row }) => {
        const f = features[idx];
        const key = `${keyPrefix}${idx}`;
        const y = top + TRACK_PAD + row * rowStride;
        const label = f.gene || null;
        const labelW = label ? label.length * 6 : 0;
        const center = (x0 + x1) / 2;
        const fits = label && labelW <= x1 - x0 + 14 && (labelEnds[row] ?? -Infinity) + 4 <= center - labelW / 2;
        if (fits) labelEnds[row] = center + labelW / 2;
        return (
          <g key={key}>
            <Glyph
              x0={x0}
              x1={x1}
              y={y}
              h={GENE_ROW_H}
              strand={f.strand}
              fill={isAcrFeature(f) ? ACR_ACA_COLOR : fixedColor || featureColor(f.feature_type)}
              className="igv-feature"
              selected={selectedKey === key}
              onClick={(evt) => onSelect(evt, kind, f, key)}
            />
            {fits && (
              <text x={center} y={y + GENE_ROW_H + 11} fontSize={10} fill="#333" textAnchor="middle" fontFamily={FONT} pointerEvents="none">
                {label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
});

// Each CRISPR array is a line along its extent (one per CRISPR-Cas type, see arrayColors), with its spacers
// (black triangles, the same arrow shape as a spacer hit) and its repeats
// (white squares) drawn on top of the line. Zoomed out, an array is just a bar.
// Everything is clickable: the array (its position), a spacer (sequence and
// position), a repeat (sequence).
const ArrayLayer = memo(function ArrayLayer({ arrays, viewStart, viewEnd, dataW, top, detail, selectedKey, onSelect }) {
  const span = Math.max(1, viewEnd - viewStart);
  const xOf = (bp) => ((bp - viewStart) / span) * dataW;
  const mid = top + ARRAY_TRACK_H / 2;
  const visible = arrays.filter((a) => a.end >= viewStart && a.start <= viewEnd);
  return (
    <g>
      {visible.map((a) => {
        const x0 = xOf(a.start);
        const w = Math.max(xOf(a.end) - x0, 3);
        const arrayKey = `a${a.array_id}`;
        const colors = arrayColors(a.array_type);
        const barH = detail ? 3 : colors.length > 1 ? 6 : 10; // height of each line
        const barGap = 1;
        const barsH = colors.length * barH + (colors.length - 1) * barGap;
        const pick = (evt) => onSelect(evt, "array", a, arrayKey);
        return (
          <g key={a.array_id}>
            {/* the line itself is thin, so a taller invisible strip makes it easy to click */}
            <rect x={x0} y={mid - 7} width={w} height={14} fill="transparent" onClick={pick} />
            {colors.map((color, i) => (
              <rect
                key={color}
                x={x0}
                y={mid - barsH / 2 + i * (barH + barGap)}
                width={w}
                height={barH}
                fill={color}
                className="igv-feature"
                stroke={selectedKey === arrayKey ? "#111" : undefined}
                strokeWidth={selectedKey === arrayKey ? 1.5 : undefined}
                onClick={pick}
              />
            ))}
            {detail &&
              a.repeats
                .filter((r) => r.end >= viewStart && r.start <= viewEnd)
                .map((r) => {
                  const key = `ar${a.array_id}:${r.start}`;
                  const cx = (xOf(r.start) + xOf(r.end + 1)) / 2;
                  return (
                    <rect
                      key={key}
                      x={cx - ARRAY_REPEAT_SIZE / 2}
                      y={mid - ARRAY_REPEAT_SIZE / 2}
                      width={ARRAY_REPEAT_SIZE}
                      height={ARRAY_REPEAT_SIZE}
                      fill={ARRAY_REPEAT_FILL}
                      stroke={selectedKey === key ? "#111" : ARRAY_REPEAT_STROKE}
                      strokeWidth={selectedKey === key ? 2 : 1}
                      className="igv-feature"
                      onClick={(evt) => onSelect(evt, "repeat", r, key)}
                    />
                  );
                })}
            {detail &&
              a.spacers
                .filter((sp) => sp.end >= viewStart && sp.start <= viewEnd)
                .map((sp) => {
                  const key = `as${a.array_id}:${sp.start}`;
                  const sx0 = xOf(sp.start);
                  const sx1 = xOf(sp.end + 1);
                  const cx = (sx0 + sx1) / 2;
                  const half = Math.max((sx1 - sx0) / 2, 3); // never narrower than a 6 px triangle
                  return (
                    <Glyph
                      key={key}
                      x0={cx - half}
                      x1={cx + half}
                      y={mid - ARRAY_SPACER_H / 2}
                      h={ARRAY_SPACER_H}
                      strand="+"
                      fill={ARRAY_SPACER_COLOR}
                      className="igv-feature"
                      selected={selectedKey === key}
                      onClick={(evt) => onSelect(evt, "spacer", sp, key)}
                    />
                  );
                })}
          </g>
        );
      })}
    </g>
  );
});

// --- the browser ------------------------------------------------------------
export default function GenomeBrowser({ fname, contigId }) {
  // A contig that was open before (and then left, e.g. for another page) is
  // reopened from the genome cache: its tracks are already there, and so is
  // the window it was left on, so the first paint is the finished browser,
  // not a "Loading tracks…" placeholder followed by the whole contig.
  const stored = fname && contigId ? genomeCache.peekTracks(fname, contigId) : undefined;
  const [status, setStatus] = useState(stored ? stored.status : "idle"); // idle | loading | ready | empty | error
  const [error, setError] = useState(null);
  const [contigName, setContigName] = useState(stored?.contigName ?? "");
  const [length, setLength] = useState(stored?.length ?? 1);
  const [hits, setHits] = useState(stored?.hits ?? []);
  const [features, setFeatures] = useState(stored?.features ?? []);
  const [arrays, setArrays] = useState(stored?.arrays ?? []);
  const [view, setView] = useState(() =>
    stored && stored.status === "ready" ? genomeCache.getWindow(fname, contigId) ?? [0, stored.length] : [0, 1]
  );
  // Always the window as last rendered, and which contig's tracks and window
  // are on screen right now: together they let the cleanup below save the
  // window of the contig being left (and never one belonging to another).
  const viewRef = useRef(view);
  viewRef.current = view;
  const shownKey = useRef(stored && stored.status === "ready" ? `${fname}:${contigId}` : null);
  const [region, setRegion] = useState(null); // {a, b}: ruler rubber band, in px within the data panel
  const [dragging, setDragging] = useState(false);
  const [popup, setPopup] = useState(null); // { x, y, kind, item, key }
  const [locusText, setLocusText] = useState("");
  const [locusError, setLocusError] = useState(null);

  const [container, setContainer] = useState(null);
  const [width, setWidth] = useState(900);
  const wrapRef = useRef(null);
  const svgRef = useRef(null);
  const cursorLineRef = useRef(null);
  const cursorReadoutRef = useRef(null);
  const editingLocus = useRef(false);
  const dragRef = useRef(null);
  const movedRef = useRef(false);

  // --- size ---
  useLayoutEffect(() => {
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width > 0) setWidth(rect.width);
    const observer = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (w > 0) setWidth(w);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  // --- data ---
  useEffect(() => {
    if (!fname || !contigId) {
      setStatus("idle");
      setHits([]);
      setFeatures([]);
      setArrays([]);
      setPopup(null);
      shownKey.current = null;
      return;
    }
    const key = `${fname}:${contigId}`;
    let cancelled = false;
    setPopup(null);

    // Puts a contig's tracks on screen, in the window it was last left at
    // (the whole contig if it has not been visited before).
    const show = (data) => {
      if (data.status === "empty") {
        shownKey.current = null;
        setStatus("empty");
        return;
      }
      setContigName(data.contigName);
      setLength(data.length);
      setHits(data.hits);
      setFeatures(data.features);
      setArrays(data.arrays || []);
      setView(genomeCache.getWindow(fname, contigId) ?? [0, data.length]);
      setLocusError(null);
      setError(null);
      setStatus("ready");
      shownKey.current = key;
    };

    const alreadyLoaded = genomeCache.peekTracks(fname, contigId);
    if (alreadyLoaded) {
      show(alreadyLoaded);
    } else {
      setStatus("loading");
      setError(null);
      genomeCache
        .loadTracks(fname, contigId, async () => {
          const [hitsData, featuresData, arraysData] = await Promise.all([
            api.getGenomeHits(fname, contigId),
            api.getGenomeFeatures(fname, contigId),
            // The array track is a bonus: if it can't be loaded, the rest of the browser still works.
            api.getGenomeArrays(fname, contigId).catch(() => ({ arrays: [] })),
          ]);
          const contigLength = hitsData.length || 0;
          if (contigLength === 0) return { status: "empty" };
          return {
            status: "ready",
            contigName: hitsData.contig_name || `contig ${contigId}`,
            length: contigLength,
            hits: hitsData.hits || [],
            features: featuresData.features || [],
            arrays: arraysData.arrays || [],
          };
        })
        .then((data) => {
          if (!cancelled) show(data);
        })
        .catch((e) => {
          if (!cancelled) {
            setError(e instanceof ApiError ? e.message : "Failed to load the genome tracks.");
            setStatus("error");
          }
        });
    }

    return () => {
      cancelled = true;
      // Leaving this contig, for another one or for another page: remember
      // the window it was left on, so it reopens there.
      if (shownKey.current === key) genomeCache.setWindow(fname, contigId, viewRef.current);
    };
  }, [fname, contigId]);

  // --- view helpers (clamping, zoom) ---
  const clampView = useCallback(
    (start, end) => {
      const minSpan = Math.min(MIN_WINDOW, length);
      let s = start;
      let e = end;
      if (e - s < minSpan) {
        const mid = (s + e) / 2;
        s = mid - minSpan / 2;
        e = mid + minSpan / 2;
      }
      if (e - s > length) {
        s = 0;
        e = length;
      }
      if (s < 0) {
        e -= s;
        s = 0;
      }
      if (e > length) {
        s -= e - length;
        e = length;
      }
      return [Math.max(0, s), Math.min(length, e)];
    },
    [length]
  );

  const [viewStart, viewEnd] = view;
  const span = Math.max(1, viewEnd - viewStart);
  const dataW = Math.max(width - GUTTER - PAD_RIGHT, 50);
  const xOf = (bp) => ((bp - viewStart) / span) * dataW;
  const bpAtX = (x) => viewStart + (x / dataW) * span;

  // Everything the window-level listeners need, kept current without
  // re-subscribing them on every render.
  const live = useRef({});
  live.current = { view, length, dataW, clampView };

  const zoomBy = useCallback((factor, pivotBp) => {
    setView(([s, e]) => {
      const { clampView: clamp, length: len } = live.current;
      const curSpan = e - s;
      const newSpan = Math.max(Math.min(MIN_WINDOW, len), Math.min(len, curSpan * factor));
      const pivot = pivotBp ?? (s + e) / 2;
      const ratio = (pivot - s) / curSpan;
      const start = pivot - ratio * newSpan;
      return clamp(start, start + newSpan);
    });
  }, []);

  // --- derived data for the current window ---
  const fullCoverage = useMemo(() => {
    const bins = 240;
    const diff = new Int32Array(bins + 1);
    for (const h of hits) {
      const i0 = Math.max(0, Math.min(bins - 1, Math.floor((h.start / length) * bins)));
      const i1 = Math.max(0, Math.min(bins - 1, Math.floor((h.end / length) * bins)));
      diff[i0] += 1;
      diff[i1 + 1] -= 1;
    }
    let run = 0;
    let max = 1;
    const counts = [];
    for (let i = 0; i < bins; i++) {
      run += diff[i];
      counts.push(run);
      if (run > max) max = run;
    }
    return { counts, max, bins };
  }, [hits, length]);

  const coverage = useMemo(() => {
    const bins = Math.max(10, Math.floor(dataW / 2));
    const binSize = span / bins;
    const diff = new Int32Array(bins + 1);
    for (const h of hits) {
      if (h.end < viewStart || h.start > viewEnd) continue;
      const i0 = Math.max(0, Math.min(bins - 1, Math.floor((Math.max(h.start, viewStart) - viewStart) / binSize)));
      const i1 = Math.max(0, Math.min(bins - 1, Math.floor((Math.min(h.end, viewEnd) - viewStart) / binSize)));
      diff[i0] += 1;
      diff[i1 + 1] -= 1;
    }
    let run = 0;
    let max = 0;
    const bars = [];
    for (let i = 0; i < bins; i++) {
      run += diff[i];
      if (run > 0) bars.push([i, run]);
      if (run > max) max = run;
    }
    return { bars, max: Math.max(max, 1), rawMax: max, binW: dataW / bins };
  }, [hits, viewStart, viewEnd, span, dataW]);

  // Cas genes (is_cas = 1) go in their own track; everything else stays in Annotations.
  const { casFeatures, otherFeatures } = useMemo(() => {
    const cas = [];
    const other = [];
    for (const f of features) (isCasFeature(f) ? cas : other).push(f);
    return { casFeatures: cas, otherFeatures: other };
  }, [features]);
  const casAcrAcaCount = useMemo(() => casFeatures.filter(isAcrFeature).length, [casFeatures]);

  const hitsVisible = span <= HITS_VISIBLE_SPAN;
  const genesVisible = span <= GENES_VISIBLE_SPAN;

  const hitsPacked = useMemo(
    () => (hitsVisible ? packIntervals(hits, viewStart, viewEnd, dataW, 2, HIT_MAX_ROWS) : { placed: [], rowCount: 0, hidden: 0 }),
    [hits, viewStart, viewEnd, dataW, hitsVisible]
  );
  const genesPacked = useMemo(
    () => (genesVisible ? packIntervals(otherFeatures, viewStart, viewEnd, dataW, 5, GENE_MAX_ROWS) : { placed: [], rowCount: 0, hidden: 0 }),
    [otherFeatures, viewStart, viewEnd, dataW, genesVisible]
  );
  // There are few cas genes on a contig, so (unlike the annotations) they are
  // drawn at every zoom level.
  const casPacked = useMemo(
    () => packIntervals(casFeatures, viewStart, viewEnd, dataW, 5, CAS_MAX_ROWS),
    [casFeatures, viewStart, viewEnd, dataW]
  );

  const hitsInView = useMemo(
    () => hits.reduce((n, h) => (h.end >= viewStart && h.start <= viewEnd ? n + 1 : n), 0),
    [hits, viewStart, viewEnd]
  );

  // Which main array types are on this contig (for the legend), and whether any array has none.
  const { arrayTypesPresent, untypedArrays } = useMemo(() => {
    const present = new Set();
    let untyped = false;
    for (const a of arrays) {
      const types = arrayMainTypes(a.array_type);
      if (types.length === 0) untyped = true;
      types.forEach((t) => present.add(t));
    }
    return { arrayTypesPresent: ARRAY_TYPES.filter((t) => present.has(t)), untypedArrays: untyped };
  }, [arrays]);

  const autoPresent = useMemo(() => hits.some((h) => h.auto === 1), [hits]);
  const strandsPresent = useMemo(() => new Set(hits.map((h) => (h.strand === "+" || h.strand === "-" ? h.strand : "."))), [hits]);

  const legendTypes = useMemo(() => {
    const seen = new Map();
    for (const f of otherFeatures) {
      const label = f.feature_type || "other";
      if (!seen.has(label)) seen.set(label, featureColor(f.feature_type));
    }
    return [...seen.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [otherFeatures]);

  // --- vertical layout ---
  const yRuler = IDEO_H;
  const yCov = yRuler + RULER_H;
  const yHits = yCov + COVERAGE_H;
  const hitsH = hitsVisible
    ? Math.max(MESSAGE_TRACK_H, TRACK_PAD * 2 + Math.max(1, hitsPacked.rowCount) * (HIT_ROW_H + HIT_ROW_GAP) + (hitsPacked.hidden ? 16 : 0))
    : MESSAGE_TRACK_H;
  const yGenes = yHits + hitsH;
  const genesH = genesVisible
    ? Math.max(MESSAGE_TRACK_H, TRACK_PAD * 2 + Math.max(1, genesPacked.rowCount) * (GENE_ROW_H + GENE_LABEL_H + GENE_ROW_GAP) + (genesPacked.hidden ? 16 : 0))
    : MESSAGE_TRACK_H;
  const yArrays = yGenes + genesH;
  // The cas genes have a track of their own below the arrays.
  const yCas = yArrays + ARRAY_TRACK_H;
  const casH = Math.max(
    MESSAGE_TRACK_H,
    TRACK_PAD * 2 + Math.max(1, casPacked.rowCount) * (GENE_ROW_H + GENE_LABEL_H + GENE_ROW_GAP) + (casPacked.hidden ? 16 : 0)
  );
  const totalH = yCas + casH + 4;
  const arrayDetail = span <= ARRAY_DETAIL_SPAN;
  const arraysInView = useMemo(
    () => arrays.reduce((n, a) => (a.end >= viewStart && a.start <= viewEnd ? n + 1 : n), 0),
    [arrays, viewStart, viewEnd]
  );

  // --- ruler ticks ---
  const ticks = useMemo(() => {
    const step = niceStep(span / Math.max(2, dataW / 120));
    const minor = step / 5;
    const major = [];
    const minors = [];
    for (let t = Math.ceil(viewStart / step) * step; t <= viewEnd; t += step) major.push(t);
    for (let t = Math.ceil(viewStart / minor) * minor; t <= viewEnd; t += minor) {
      if (Math.abs(t / step - Math.round(t / step)) > 1e-6) minors.push(t);
    }
    return { step, major, minors };
  }, [viewStart, viewEnd, span, dataW]);

  // --- locus box ---
  const locusString = `${contigName}:${formatCoord(Math.max(1, viewStart))}-${formatCoord(viewEnd)}`;
  useEffect(() => {
    if (!editingLocus.current) setLocusText(locusString);
  }, [locusString]);

  const jumpTo = (start, end) => {
    const [ns, ne] = clampView(start, end);
    setView([ns, ne]);
    setLocusText(`${contigName}:${formatCoord(Math.max(1, ns))}-${formatCoord(ne)}`);
    setLocusError(null);
    wrapRef.current?.focus({ preventScroll: true }); // back to keyboard navigation
  };

  const handleLocusSubmit = (evt) => {
    evt.preventDefault();
    const text = locusText.trim();
    if (!text) return;
    const parsed = parseLocus(text, length);
    if (parsed) {
      jumpTo(parsed[0], parsed[1]);
      return;
    }
    // Not coordinates: IGV also takes a feature name, so try gene names.
    const wanted = text.toLowerCase();
    const hit = features.find((f) => f.gene && f.gene.toLowerCase() === wanted);
    if (hit) {
      const pad = Math.max(300, (hit.end - hit.start) * 0.4);
      jumpTo(hit.start - pad, hit.end + pad);
      return;
    }
    setLocusError(`"${text}" is neither a locus (e.g. 12,000-45,000) nor a gene name on this contig.`);
  };

  // --- zoom slider (log scale: right = zoomed in) ---
  const minSpan = Math.min(MIN_WINDOW, length);
  const sliderValue = length > minSpan ? Math.round(1000 * (1 - Math.log(span / minSpan) / Math.log(length / minSpan))) : 0;
  const handleSlider = (evt) => {
    const v = Number(evt.target.value) / 1000;
    const newSpan = minSpan * Math.pow(length / minSpan, 1 - v);
    zoomBy(newSpan / span);
  };

  // --- pointer interaction ---
  const localPoint = (evt) => {
    const rect = svgRef.current.getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  };

  const handleMouseDown = (evt) => {
    if (evt.button !== 0) return;
    wrapRef.current?.focus({ preventScroll: true });
    setPopup(null);
    const { x, y } = localPoint(evt);
    movedRef.current = false;
    if (y < IDEO_H) {
      // ideogram: centre the window where you press, then drag it around
      const bp = ((Math.max(GUTTER, x) - GUTTER) / dataW) * length;
      dragRef.current = { mode: "overview" };
      const half = span / 2;
      setView(clampView(bp - half, bp + half));
      setDragging(true);
      return;
    }
    if (x < GUTTER) return;
    if (y < yCov) {
      const px = Math.max(0, Math.min(dataW, x - GUTTER));
      dragRef.current = { mode: "region", x0: px, x1: px };
      setRegion({ a: px, b: px });
      setDragging(true);
      return;
    }
    dragRef.current = { mode: "pan", startX: evt.clientX, origin: [viewStart, viewEnd] };
    setDragging(true);
  };

  useEffect(() => {
    const onMove = (evt) => {
      const drag = dragRef.current;
      if (!drag || !svgRef.current) return;
      const { dataW: dw, length: len, clampView: clamp } = live.current;
      const rect = svgRef.current.getBoundingClientRect();
      const x = evt.clientX - rect.left;
      if (drag.mode === "pan") {
        const dx = evt.clientX - drag.startX;
        if (Math.abs(dx) > 3) movedRef.current = true;
        const dBp = -(dx / dw) * (drag.origin[1] - drag.origin[0]);
        setView(clamp(drag.origin[0] + dBp, drag.origin[1] + dBp));
      } else if (drag.mode === "overview") {
        movedRef.current = true;
        const bp = ((Math.max(GUTTER, Math.min(GUTTER + dw, x)) - GUTTER) / dw) * len;
        setView(([s, e]) => clamp(bp - (e - s) / 2, bp + (e - s) / 2));
      } else if (drag.mode === "region") {
        const px = Math.max(0, Math.min(dw, x - GUTTER));
        if (Math.abs(px - drag.x0) > 3) movedRef.current = true;
        drag.x1 = px;
        setRegion({ a: drag.x0, b: px });
      }
    };
    const onUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      if (drag?.mode === "region") {
        setRegion(null);
        const { view: v, dataW: dw, clampView: clamp } = live.current;
        const bpAt = (px) => v[0] + (px / dw) * (v[1] - v[0]);
        if (Math.abs(drag.x1 - drag.x0) > 4) {
          setView(clamp(bpAt(Math.min(drag.x0, drag.x1)), bpAt(Math.max(drag.x0, drag.x1))));
        } else {
          // a plain click on the ruler centres the window there
          const c = bpAt(drag.x0);
          setView(([vs, ve]) => clamp(c - (ve - vs) / 2, c + (ve - vs) / 2));
        }
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  // Cursor guide + position readout, updated without re-rendering anything.
  const handleMouseMove = (evt) => {
    const line = cursorLineRef.current;
    const readout = cursorReadoutRef.current;
    if (!line || !readout) return;
    const { x, y } = localPoint(evt);
    if (x < GUTTER || x > GUTTER + dataW || y < yRuler || dragRef.current) {
      line.setAttribute("visibility", "hidden");
      if (!dragRef.current) readout.textContent = "";
      return;
    }
    // The line is inside the group translated by GUTTER, so it takes
    // data-panel coordinates (x - GUTTER), the same as bpAtX below. Using the
    // raw svg x here drew it GUTTER pixels to the right of the pointer.
    line.setAttribute("x1", x - GUTTER);
    line.setAttribute("x2", x - GUTTER);
    line.setAttribute("visibility", "visible");
    readout.textContent = `${contigName}:${formatCoord(bpAtX(x - GUTTER))}`;
  };
  const handleMouseLeave = () => {
    cursorLineRef.current?.setAttribute("visibility", "hidden");
    if (cursorReadoutRef.current) cursorReadoutRef.current.textContent = "";
  };

  const handleDoubleClick = (evt) => {
    const { x, y } = localPoint(evt);
    if (x < GUTTER || y < yRuler) return;
    zoomBy(0.5, bpAtX(x - GUTTER));
  };

  const handleSelect = useCallback((evt, kind, item, key) => {
    evt.stopPropagation();
    if (movedRef.current) return; // that was the end of a drag, not a click
    // Relative to the svg: it sits at the canvas's top-left, and the popup is placed inside the canvas.
    const box = svgRef.current.getBoundingClientRect();
    setPopup({ x: evt.clientX - box.left, y: evt.clientY - box.top, kind, item, key });
  }, []);

  // Pinch / Ctrl+scroll zooms around the pointer; a horizontal scroll gesture pans.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (evt) => {
      const svg = svgRef.current;
      if (!svg) return;
      const { view: v, dataW: dw, clampView: clamp } = live.current;
      if (evt.ctrlKey || evt.metaKey) {
        evt.preventDefault();
        const x = Math.max(0, Math.min(dw, evt.clientX - svg.getBoundingClientRect().left - GUTTER));
        const factor = Math.max(0.5, Math.min(2, Math.exp(evt.deltaY * 0.01)));
        zoomBy(factor, v[0] + (x / dw) * (v[1] - v[0]));
      } else if (Math.abs(evt.deltaX) > Math.abs(evt.deltaY)) {
        evt.preventDefault();
        const dBp = (evt.deltaX / dw) * (v[1] - v[0]);
        setView(clamp(v[0] + dBp, v[1] + dBp));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomBy, status]);

  const handleKeyDown = (evt) => {
    if (evt.target.tagName === "INPUT") return; // typing in the locus box
    const [s, e] = view;
    const step = (e - s) * 0.25;
    if (evt.key === "ArrowLeft") setView(clampView(s - step, e - step));
    else if (evt.key === "ArrowRight") setView(clampView(s + step, e + step));
    else if (evt.key === "+" || evt.key === "=") zoomBy(0.5);
    else if (evt.key === "-" || evt.key === "_") zoomBy(2);
    else if (evt.key === "Home") setView([0, length]);
    else if (evt.key === "Escape") setPopup(null);
    else return;
    evt.preventDefault();
  };

  const zoomToFeature = (item) => {
    const pad = Math.max(300, (item.end - item.start) * 0.4);
    setView(clampView(item.start - pad, item.end + pad));
    setPopup(null);
  };

  // --- non-ready states ---
  if (status === "idle") {
    return <div className="igv-empty">Choose a genome and a contig above to load its tracks.</div>;
  }
  if (status === "loading") {
    return <div className="igv-empty">Loading tracks…</div>;
  }
  if (status === "error") {
    return <div className="error-banner">{error}</div>;
  }
  if (status === "empty") {
    return <div className="igv-empty">This contig has no length recorded, so there is nothing to draw.</div>;
  }

  const ideoBarY = 12;
  const ideoBarH = 20;
  const viewBoxX = (viewStart / length) * dataW;
  const viewBoxW = Math.max(((viewEnd - viewStart) / length) * dataW, 3);

  return (
    <div>
      <div
        className="igv"
        ref={wrapRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        aria-label="Genome browser. Arrow keys pan, plus and minus zoom."
      >
        <div className="igv-toolbar">
          <form className="igv-locus" onSubmit={handleLocusSubmit}>
            <input
              className="select-input igv-locus-input"
              type="text"
              spellCheck={false}
              aria-label="Locus or gene name"
              placeholder="contig:start-end, or a gene name"
              value={locusText}
              onChange={(e) => setLocusText(e.target.value)}
              onFocus={(e) => {
                editingLocus.current = true;
                e.target.select();
              }}
              onBlur={() => {
                // Deliberately leaves the text alone: blur fires when you press Go,
                // before the form submits. The box refreshes itself on the next view change.
                editingLocus.current = false;
              }}
            />
            <button type="submit" className="btn">
              Go
            </button>
          </form>
          <div className="igv-zoom" role="group" aria-label="Zoom">
            <button type="button" className="btn igv-zoom-btn" onClick={() => zoomBy(2)} aria-label="Zoom out" title="Zoom out (-)">
              −
            </button>
            <input type="range" min={0} max={1000} value={sliderValue} onChange={handleSlider} aria-label="Zoom level" />
            <button type="button" className="btn igv-zoom-btn" onClick={() => zoomBy(0.5)} aria-label="Zoom in" title="Zoom in (+)">
              +
            </button>
          </div>
          {/* These three always share a row (the group wraps as one unit), so the
              Gini, in the middle, is always halfway between the other two. */}
          <div className="igv-toolbar-tail">
            <button type="button" className="btn" onClick={() => setView([0, length])} title="Show the whole contig (Home)">
              Whole contig
            </button>
            <GenomeGini fname={fname} />
            <span className="igv-toolbar-info">
              {formatSpan(span)} · {hitsInView.toLocaleString("en-US")} {hitsInView === 1 ? "hit" : "hits"} in view
            </span>
          </div>
        </div>
        {locusError && <div className="error-banner igv-locus-error">{locusError}</div>}

        <div ref={setContainer} className="igv-canvas">
          <svg
            ref={svgRef}
            width={width}
            height={totalH}
            className={"igv-svg" + (dragging ? " dragging" : "")}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            onDoubleClick={handleDoubleClick}
            role="img"
            aria-label={`${contigName}, ${formatCoord(length)} bp, ${hits.length} spacer hits`}
          >
            <defs>
              <clipPath id="igv-data-clip">
                <rect x={0} y={0} width={dataW} height={totalH} />
              </clipPath>
            </defs>

            {/* ---- ideogram ---- */}
            <text x={GUTTER - 10} y={ideoBarY + 9} fontSize={12} fontWeight={600} fill="#222" textAnchor="end" fontFamily={FONT}>
              {contigName.length > 17 ? `${contigName.slice(0, 16)}…` : contigName}
            </text>
            <text x={GUTTER - 10} y={ideoBarY + 23} fontSize={10} fill="#78838a" textAnchor="end" fontFamily={FONT}>
              {formatSpan(length)}
            </text>
            <g transform={`translate(${GUTTER} 0)`}>
              <rect x={0} y={ideoBarY} width={dataW} height={ideoBarH} rx={ideoBarH / 2} fill="#f6f8f8" stroke="#b9c2c6" />
              <g clipPath="url(#igv-ideo-clip)">
                {fullCoverage.counts.map((c, i) =>
                  c > 0 ? (
                    <rect
                      key={i}
                      x={(i / fullCoverage.bins) * dataW}
                      y={ideoBarY + ideoBarH - 1 - (c / fullCoverage.max) * (ideoBarH - 6)}
                      width={dataW / fullCoverage.bins + 0.4}
                      height={(c / fullCoverage.max) * (ideoBarH - 6)}
                      fill="#b8c6d0"
                    />
                  ) : null
                )}
              </g>
              <clipPath id="igv-ideo-clip">
                <rect x={0} y={ideoBarY} width={dataW} height={ideoBarH} rx={ideoBarH / 2} />
              </clipPath>
              <rect
                x={viewBoxX}
                y={ideoBarY - 3}
                width={viewBoxW}
                height={ideoBarH + 6}
                fill="rgba(214,48,48,0.10)"
                stroke="#d63030"
                strokeWidth={1.5}
              />
            </g>

            {/* ---- ruler ---- */}
            <line x1={0} x2={width} y1={yRuler} y2={yRuler} stroke="#dfe4e6" />
            <g transform={`translate(${GUTTER} ${yRuler})`}>
              <line x1={0} x2={dataW} y1={14} y2={14} stroke="#c3cbcf" />
              <rect x={dataW / 2 - 38} y={6} width={76} height={16} fill="#fff" />
              <text x={dataW / 2} y={18} fontSize={11} fill="#444" textAnchor="middle" fontFamily={FONT}>
                {formatSpan(span)}
              </text>
              <g clipPath="url(#igv-data-clip)">
                <line x1={0} x2={dataW} y1={RULER_H - 1} y2={RULER_H - 1} stroke="#9aa5ab" />
                {ticks.minors.map((t) => (
                  <line key={`m${t}`} x1={xOf(t)} x2={xOf(t)} y1={RULER_H - 5} y2={RULER_H - 1} stroke="#9aa5ab" />
                ))}
                {ticks.major.map((t) => (
                  <g key={`M${t}`}>
                    <line x1={xOf(t)} x2={xOf(t)} y1={RULER_H - 11} y2={RULER_H - 1} stroke="#4a555b" />
                    <text
                      x={xOf(t)}
                      y={RULER_H - 16}
                      fontSize={10.5}
                      fill="#333"
                      textAnchor={xOf(t) < 30 ? "start" : xOf(t) > dataW - 30 ? "end" : "middle"}
                      fontFamily={FONT}
                    >
                      {formatTick(t, ticks.step)}
                    </text>
                  </g>
                ))}
                {region && (
                  <rect
                    x={Math.min(region.a, region.b)}
                    y={0}
                    width={Math.abs(region.b - region.a)}
                    height={RULER_H}
                    fill="rgba(60,110,200,0.16)"
                    stroke="#3c6ec8"
                    strokeWidth={1}
                  />
                )}
              </g>
            </g>

            {/* ---- track name panel + separators ---- */}
            {[yCov, yHits, yGenes, yArrays, yCas].map((y) => (
              <line key={y} x1={0} x2={width} y1={y} y2={y} stroke="#dfe4e6" />
            ))}
            <line x1={GUTTER} x2={GUTTER} y1={yRuler} y2={totalH} stroke="#dfe4e6" />
            <TrackName y={yCov} h={COVERAGE_H} name="Spacer hit coverage" sub={`${hits.length.toLocaleString("en-US")} hits`} center />
            <TrackName y={yHits} h={hitsH} name="Spacer hits" sub={hitsVisible ? `${hitsInView.toLocaleString("en-US")} in view` : ""} />
            <TrackName y={yGenes} h={genesH} name="Annotations" sub={`${otherFeatures.length.toLocaleString("en-US")} features`} />
            <TrackName
              y={yArrays}
              h={ARRAY_TRACK_H}
              name="CRISPR arrays"
              sub={`${arrays.length.toLocaleString("en-US")} ${arrays.length === 1 ? "array" : "arrays"}`}
            />
            <TrackName
              y={yCas}
              h={casH}
              name="Cas genes"
              sub={`${casFeatures.length.toLocaleString("en-US")} ${casFeatures.length === 1 ? "gene" : "genes"}`}
              sub2={casAcrAcaCount > 0 ? `incl. ${casAcrAcaCount.toLocaleString("en-US")} Acr/Aca` : undefined}
            />

            {/* ---- tracks (clipped to the data panel) ---- */}
            <g transform={`translate(${GUTTER} 0)`}>
              <g clipPath="url(#igv-data-clip)">
                {/* coverage */}
                <text x={5} y={yCov + 12} fontSize={10} fill="#5b6770" fontFamily={FONT}>
                  [0 - {coverage.rawMax}]
                </text>
                <CoverageLayer bars={coverage.bars} binW={coverage.binW} top={yCov} height={COVERAGE_H} max={coverage.max} />
                <line x1={0} x2={dataW} y1={yCov + COVERAGE_H - 6} y2={yCov + COVERAGE_H - 6} stroke="#e4e8ea" />

                {/* hits */}
                {hitsVisible ? (
                  <>
                    <HitsLayer hits={hits} placed={hitsPacked.placed} top={yHits} selectedKey={popup?.key} onSelect={handleSelect} />
                    {hitsInView === 0 && (
                      <text x={dataW / 2} y={yHits + hitsH / 2 + 4} fontSize={11} fill="#8a959b" textAnchor="middle" fontFamily={FONT}>
                        No spacer hits in this window
                      </text>
                    )}
                    {hitsPacked.hidden > 0 && (
                      <text x={6} y={yHits + hitsH - 6} fontSize={10} fill="#b04040" fontFamily={FONT}>
                        {hitsPacked.hidden.toLocaleString("en-US")} more hits not shown (too dense), zoom in
                      </text>
                    )}
                  </>
                ) : (
                  <ZoomMessage y={yHits} h={hitsH} w={dataW} text={`Zoom in to see individual hits (visible below ${formatSpan(HITS_VISIBLE_SPAN)})`} />
                )}

                {/* annotations */}
                {genesVisible ? (
                  <>
                    <GenesLayer features={otherFeatures} placed={genesPacked.placed} top={yGenes} selectedKey={popup?.key} onSelect={handleSelect} />
                    {genesPacked.placed.length === 0 && (
                      <text x={dataW / 2} y={yGenes + genesH / 2 + 4} fontSize={11} fill="#8a959b" textAnchor="middle" fontFamily={FONT}>
                        No annotated features in this window
                      </text>
                    )}
                    {genesPacked.hidden > 0 && (
                      <text x={6} y={yGenes + genesH - 6} fontSize={10} fill="#b04040" fontFamily={FONT}>
                        {genesPacked.hidden.toLocaleString("en-US")} more features not shown (overlapping), zoom in
                      </text>
                    )}
                  </>
                ) : (
                  <ZoomMessage y={yGenes} h={genesH} w={dataW} text={`Zoom in to see annotations (visible below ${formatSpan(GENES_VISIBLE_SPAN)})`} />
                )}

                {/* CRISPR arrays */}
                <ArrayLayer arrays={arrays} viewStart={viewStart} viewEnd={viewEnd} dataW={dataW} top={yArrays} detail={arrayDetail} selectedKey={popup?.key} onSelect={handleSelect} />
                {arraysInView === 0 ? (
                  <text x={dataW / 2} y={yArrays + ARRAY_TRACK_H / 2 + 4} fontSize={11} fill="#8a959b" textAnchor="middle" fontFamily={FONT}>
                    {arrays.length === 0 ? "No CRISPR arrays on this contig" : "No CRISPR arrays in this window"}
                  </text>
                ) : (
                  !arrayDetail && (
                    <text x={6} y={yArrays + 12} fontSize={10} fill="#8a959b" fontFamily={FONT}>
                      Zoom in to see spacers and repeats (below {formatSpan(ARRAY_DETAIL_SPAN)})
                    </text>
                  )
                )}

                {/* cas genes: their own track, below the arrays */}
                {casFeatures.length === 0 ? (
                  <text x={dataW / 2} y={yCas + casH / 2 + 4} fontSize={11} fill="#8a959b" textAnchor="middle" fontFamily={FONT}>
                    No cas genes on this contig
                  </text>
                ) : (
                  <>
                    <GenesLayer
                      features={casFeatures}
                      placed={casPacked.placed}
                      top={yCas}
                      selectedKey={popup?.key}
                      onSelect={handleSelect}
                      kind="cas"
                      keyPrefix="c"
                      fixedColor={CAS_COLOR}
                    />
                    {casPacked.hidden > 0 && (
                      <text x={6} y={yCas + casH - 6} fontSize={10} fill="#8a959b" fontFamily={FONT}>
                        {casPacked.hidden.toLocaleString("en-US")} more cas genes not shown (overlapping), zoom in
                      </text>
                    )}
                  </>
                )}

                {/* cursor guide */}
                <line
                  ref={cursorLineRef}
                  x1={0}
                  x2={0}
                  y1={yRuler}
                  y2={totalH}
                  stroke="#d63030"
                  strokeWidth={1}
                  strokeDasharray="2 3"
                  opacity={0.55}
                  visibility="hidden"
                  pointerEvents="none"
                />
              </g>
            </g>
          </svg>

          {popup && (
            <Popup
              popup={popup}
              containerWidth={width}
              contigName={contigName}
              onClose={() => setPopup(null)}
              onZoom={() => zoomToFeature(popup.item)}
            />
          )}
        </div>

        <div className="igv-status">
          <span>{locusString}</span>
          <span ref={cursorReadoutRef} className="igv-cursor-readout" />
        </div>
      </div>

      <div className="igv-legend">
        <span className="igv-legend-group">
          <b>Spacer hits</b>
          {["+", "-", "."].filter((s) => strandsPresent.has(s)).map((s) => (
            <span key={s} className="igv-legend-item">
              <i style={{ background: STRAND_COLOR[s] }} />
              {STRAND_NAME[s]}
            </span>
          ))}
          {autoPresent && (
            <span className="igv-legend-item">
              <svg width={14} height={11} viewBox="0 0 14 11" aria-hidden="true">
                <rect x={0} y={1} width={14} height={9} rx={2} fill="#aeb6bb" />
                <g transform="translate(7 5.5) scale(1.2) translate(-7 -5.5)">
                  <AutoMark cx={7} cy={5.5} />
                </g>
              </svg>
              auto hit (auto = 1)
            </span>
          )}
        </span>
        {(arrays.length > 0 || casFeatures.length > 0) && (
          <span className="igv-legend-group">
            <b>CRISPR arrays</b>
            {arrays.length > 0 && (
              <>
                {arrayTypesPresent.map((t) => (
                  <span key={t} className="igv-legend-item">
                    <i style={{ background: ARRAY_TYPE_COLORS[t], height: 3 }} />
                    array, type {t}
                  </span>
                ))}
                {untypedArrays && (
                  <span className="igv-legend-item">
                    <i style={{ background: ARRAY_COLOR, height: 3 }} />
                    array, no type
                  </span>
                )}
                <span className="igv-legend-item">
                  <i style={{ background: ARRAY_SPACER_COLOR, width: 12, height: 11, borderRadius: 0, clipPath: "polygon(0 0, 100% 50%, 0 100%)" }} />
                  spacer
                </span>
                <span className="igv-legend-item">
                  <i style={{ background: ARRAY_REPEAT_FILL, width: 9, height: 9, borderRadius: 0, border: `1px solid ${ARRAY_REPEAT_STROKE}` }} />
                  repeat
                </span>
              </>
            )}
            {casFeatures.length > 0 && (
              <span className="igv-legend-item">
                <i style={{ background: CAS_COLOR }} />
                cas gene
              </span>
            )}
          </span>
        )}
        {legendTypes.length > 0 && (
          <span className="igv-legend-group">
            <b>Annotations</b>
            {legendTypes.map(([type, color]) => (
              <span key={type} className="igv-legend-item">
                <i style={{ background: color }} />
                {type}
              </span>
            ))}
          </span>
        )}
      </div>
    </div>
  );
}

function TrackName({ y, h, name, sub, sub2, center = false }) {
  const baseY = center ? y + h / 2 - (sub ? 2 : -4) : y + 20;
  return (
    <g>
      <text x={GUTTER - 10} y={baseY} fontSize={12} fill="#222" textAnchor="end" fontFamily={FONT}>
        {name}
      </text>
      {sub && (
        <text x={GUTTER - 10} y={baseY + 14} fontSize={10} fill="#78838a" textAnchor="end" fontFamily={FONT}>
          {sub}
        </text>
      )}
      {sub2 && (
        <text x={GUTTER - 10} y={baseY + 27} fontSize={10} fill="#78838a" textAnchor="end" fontFamily={FONT}>
          {sub2}
        </text>
      )}
    </g>
  );
}

function ZoomMessage({ y, h, w, text }) {
  return (
    <g>
      <rect x={0} y={y + 1} width={w} height={h - 1} fill="#fafbfb" />
      <text x={w / 2} y={y + h / 2 + 4} fontSize={11.5} fill="#78838a" textAnchor="middle" fontFamily={FONT}>
        {text}
      </text>
    </g>
  );
}

function Popup({ popup, containerWidth, contigName, onClose, onZoom }) {
  const { kind, item } = popup;
  // A spacer hit's popup has room for a 50 nt sequence on ONE row: 50 characters of the
  // 12px monospace font (0.6 em each = 7.2px), plus the label column (93px), the gap (6px),
  // the body's side padding (20px) and the border (2px). A gene's popup needs no such room.
  const SEQ_NT = 50;
  const wide = kind === "hit" || kind === "spacer" || kind === "repeat"; // these show a sequence
  const POPUP_W = wide ? Math.ceil(SEQ_NT * 12 * 0.6 + 93 + 6 + 20 + 2 + 4) : 368; // 368 = 80% of the old 460px
  const left = Math.max(8, Math.min(popup.x + 14, containerWidth - POPUP_W - 8));
  const len = item.end - item.start + 1;
  const rows =
    kind === "spacer"
      ? [
          ["Sequence", item.spacer_seq || "—"],
          ["Position", `${contigName}:${formatCoord(item.start)}–${formatCoord(item.end)}`],
        ]
      : kind === "repeat"
      ? [["Sequence", item.seq || "—"]]
      : kind === "array"
      ? [
          ["Position", `${contigName}:${formatCoord(item.start)}-${formatCoord(item.end)}`],
          ["Array type", item.array_type || "—"],
        ]
      : kind === "hit"
      ? [
          ["Sequence", item.spacer_seq || "—"],
          ["Position", `${contigName}:${formatCoord(item.start)}–${formatCoord(item.end)}`],
          ["Length", `${formatCoord(len)} bp`],
          ["Strand", STRAND_NAME[item.strand] || "unknown"],
          ["Spacer's species", item.src_species || "—"],
          ["Spacer's genome", item.src_fname || "—"],
          [
            "Spacer's position",
            item.src_contig
              ? `${item.src_contig}${
                  item.src_start != null && item.src_end != null
                    ? `:${formatCoord(item.src_start)}–${formatCoord(item.src_end)}`
                    : ""
                }`
              : "—",
          ],
        ]
      : [
          ["Gene", item.gene || "—"],
          ["Product", item.product || "—"],
          ["Position", `${contigName}:${formatCoord(item.start)}–${formatCoord(item.end)}`],
          ["Length", `${formatCoord(len)} bp`],
          ["Strand", STRAND_NAME[item.strand] || "unknown"],
        ];
  const acrAca = (kind === "cas" || kind === "feature") && isAcrFeature(item);
  const title = acrAca
    ? "Acr/Aca gene"
    : { hit: item.auto === 1 ? "Spacer hit (auto)" : "Spacer hit", spacer: "Spacer", repeat: "Repeat", array: "CRISPR array", cas: "Cas gene" }[kind] || item.feature_type || "Feature";
  const swatch = acrAca
    ? { background: ACR_ACA_COLOR }
    : kind === "hit"
      ? { background: STRAND_COLOR[item.strand] || STRAND_COLOR["."] }
      : kind === "spacer"
      ? { background: ARRAY_SPACER_COLOR }
      : kind === "repeat"
      ? { background: ARRAY_REPEAT_FILL, border: `1px solid ${ARRAY_REPEAT_STROKE}` }
      : kind === "array"
      ? { background: arrayColors(item.array_type).length > 1 ? `linear-gradient(90deg, ${arrayColors(item.array_type).map((c, i, all) => `${c} ${(i * 100) / all.length}% ${((i + 1) * 100) / all.length}%`).join(", ")})` : arrayColors(item.array_type)[0] }
      : kind === "cas"
      ? { background: CAS_COLOR }
      : { background: featureColor(item.feature_type) };
  return (
    <div className="igv-popup" style={{ left, top: Math.max(8, popup.y + 10), width: POPUP_W }} role="dialog" aria-label="Details">
      <div className="igv-popup-head">
        <span className="igv-popup-title">
          <i style={swatch} />
          {title}
        </span>
        <button type="button" className="igv-popup-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <dl className="igv-popup-body">
        {rows.map(([k, v]) => (
          <div key={k} className="igv-popup-row">
            <dt>{k}</dt>
            <dd className={k === "Sequence" && String(v).length <= SEQ_NT ? "igv-popup-seq" : undefined}>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="igv-popup-foot">
        <button type="button" className="btn" onClick={onZoom}>
          Zoom to {{ hit: "hit", spacer: "spacer", repeat: "repeat", array: "array", cas: "gene" }[kind] || "feature"}
        </button>
      </div>
    </div>
  );
}

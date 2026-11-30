"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { computeNiceTicks } from "./BarChart.jsx";

// Genomes per species: a light bar for all genomes with a darker one in
// front for those that have at least one CRISPR array, and, rotated above
// each pair, the average number of arrays per genome among the genomes
// that have any.
//
// Every species is always drawn, in the order the server sends: alphabetical,
// except that when a query or taxon selection is active the species in it come
// first. The species outside it (in_selection === false) are faded rather than
// removed, so the selection can be read against the whole dataset.

const PLOT_HEIGHT = 150; // height of the bars area (the Hits charts use 130), labels come on top of this
const FONT = "JetBrains Mono, monospace";
const MAX_FONT = 12; // label size when there is plenty of room
const MIN_FONT = 7; // never smaller than this; thin the labels out instead
const MAX_NAME_CHARS = 40; // longer species names are cut with an ellipsis
const MARGIN_LEFT = 76;
const MARGIN_RIGHT = 16;
const BAR_FRACTION = 0.8;
const COLOR_ALL = "#cfd8e3";
const COLOR_WITH_ARRAY = "#0C447C";
const FADED_OPACITY = 0.18;
const MAX_COLUMNS = 50; // species shown at once; more than this are reached with the slider

export default function ArrayChart({ data, filtered = false }) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (w > 0) setWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hasData = data && data.length > 0;

  return (
    <div>
      <div className="array-legend" aria-hidden="true">
        <span>
          <i className="array-legend-swatch" style={{ background: COLOR_ALL }} />
          All genomes
        </span>
        <span>
          <i className="array-legend-swatch" style={{ background: COLOR_WITH_ARRAY }} />
          Genomes with at least one array
        </span>
        {filtered && (
          <span>
            {/* a miniature of the real two-tone bar, faded the way the bars are */}
            <i
              className="array-legend-swatch"
              style={{
                background: `linear-gradient(to top, ${COLOR_WITH_ARRAY} 55%, ${COLOR_ALL} 55%)`,
                opacity: FADED_OPACITY * 2,
              }}
            />
            Faded: not in the current selection
          </span>
        )}
      </div>
      {/* The chart always fits the panel's width exactly, however many
          species there are: see ArrayChartSvg for how it scales. */}
      <div ref={containerRef} className="array-chart-wrap">
        {hasData ? (
          <ArrayChartRows data={data} containerWidth={width} />
        ) : (
          <div className="bar-chart-empty" style={{ height: 120 }}>
            No genome with a CRISPR array to chart yet.
          </div>
        )}
      </div>
    </div>
  );
}

// One row of at most MAX_COLUMNS species. With more species than that, a slider
// under the chart moves the window along the list, so every
// species can be reached. The y-axis scale and the column width are fixed by the
// whole dataset, so nothing rescales while the window slides.
function ArrayChartRows({ data, containerWidth }) {
  const columns = Math.min(MAX_COLUMNS, data.length);
  const maxStart = Math.max(0, data.length - MAX_COLUMNS);
  const [start, setStart] = useState(0);
  // A new answer (a new query re-sorts the species, queried ones first) starts at the
  // beginning again, otherwise the slider could be left looking at the wrong end.
  useEffect(() => setStart(0), [data]);
  const first = Math.min(start, maxStart); // data may shrink (a new query) under the slider
  const maxGenomes = useMemo(() => Math.max(1, ...data.map((d) => d.n_genomes)), [data]);
  const windowData = data.slice(first, first + MAX_COLUMNS);
  return (
    <>
      <ArrayChartSvg
        data={windowData}
        containerWidth={containerWidth}
        columns={columns}
        maxGenomes={maxGenomes}
        firstIndex={first}
        sizingData={data}
        total={data.length}
      />
      {maxStart > 0 && (
        <div className="array-slider">
          <input
            type="range"
            className="array-slider-range"
            min={0}
            max={maxStart}
            step={1}
            value={first}
            aria-label="Scroll through the species"
            onChange={(e) => setStart(Number(e.target.value))}
          />
        </div>
      )}
    </>
  );
}

function ArrayChartSvg({ data, containerWidth, columns, maxGenomes, firstIndex, total, sizingData }) {
  const labelOf = (d) => (d.species == null ? "unknown" : String(d.species));
  // A species whose (selected) genomes have no array at all has no average
  // to speak of; it is drawn as its bar of genomes with a plain 0 above it.
  const hasAvg = (d) => d.avg_arrays_per_genome_with_array != null;
  const avgText = (d) => (hasAvg(d) ? Number(d.avg_arrays_per_genome_with_array).toFixed(2) : "0");

  const width = containerWidth;
  const innerWidth = Math.max(width - MARGIN_LEFT - MARGIN_RIGHT, 1);
  const slot = innerWidth / columns; // horizontal room per species
  const barW = Math.max(slot * BAR_FRACTION, 1);

  // Rotated labels need about 1.2 lines of room across a slot. Shrink the
  // text to fit, and when even the smallest readable size would collide,
  // label only every `step`-th species (hovering any bar still names it).
  const fontSize = Math.min(MAX_FONT, Math.max(slot / 1.2, MIN_FONT));
  const step = Math.max(1, Math.ceil((fontSize * 1.2) / slot));
  const charW = fontSize * 0.6; // one character of the monospace font

  const nameOf = (d) => {
    const full = labelOf(d);
    return full.length > MAX_NAME_CHARS ? `${full.slice(0, MAX_NAME_CHARS - 1)}…` : full;
  };

  // Room for the rotated texts: names hang below the axis, the averages
  // stand above the bars.
  // Sized from ALL species, not just the ones in view, so the chart keeps the same height
  // (and the slider under it stays put) while the window slides.
  const shown = sizingData.filter((_, i) => i % step === 0); // only labelled species need room
  const longestName = Math.max(...shown.map((d) => nameOf(d).length));
  const longestAvg = Math.max(...shown.map((d) => avgText(d).length), 4);
  const margin = {
    top: Math.ceil(longestAvg * charW) + 18,
    right: MARGIN_RIGHT,
    bottom: Math.ceil(longestName * charW) + 11, // names start 8px under the axis; ~3px of air after them
    left: MARGIN_LEFT,
  };
  const innerHeight = PLOT_HEIGHT;
  const height = margin.top + innerHeight + margin.bottom;

  const { niceMax, step: tickStep } = computeNiceTicks(maxGenomes, 5);
  const yScale = (v) => innerHeight - (v / niceMax) * innerHeight;
  const ticks = Array.from({ length: Math.round(niceMax / tickStep) + 1 }, (_, i) => i * tickStep);

  return (
    <svg width={width} height={height} className="array-chart" role="img" aria-label={`Genomes per species, with and without CRISPR arrays (species ${firstIndex + 1} to ${firstIndex + data.length} of ${total})`}
      style={{ display: "block" }}
    >
      <g transform={`translate(${margin.left} ${margin.top})`}>
        {ticks.map((tv) => (
          <g key={tv}>
            <line x1={0} x2={innerWidth} y1={yScale(tv)} y2={yScale(tv)} stroke="#e2e7e8" strokeWidth={1} />
            <text x={-8} y={yScale(tv) + 4} fontSize={13} fill="#000000" textAnchor="end" fontFamily={FONT}>
              {tv}
            </text>
          </g>
        ))}
        <text
          transform={`translate(${-margin.left + 16} ${innerHeight / 2}) rotate(-90)`}
          fontSize={13}
          fill="#000000"
          textAnchor="middle"
          fontFamily={FONT}
        >
          Number of genomes
        </text>

        {data.map((d, i) => {
          const cx = i * slot + slot / 2;
          const x = cx - barW / 2;
          const topAll = yScale(d.n_genomes);
          const topWith = yScale(d.n_genomes_with_array);
          const name = labelOf(d);
          const faded = d.in_selection === false;
          const labelled = (firstIndex + i) % step === 0;
          return (
            <g key={`${name}:${i}`} opacity={faded ? FADED_OPACITY : 1}>
              <title>
                {`${name}${faded ? " (not in the current selection, showing the whole dataset)" : ""}\n` +
                  `${d.n_genomes} ${d.n_genomes === 1 ? "genome" : "genomes"}, ${d.n_genomes_with_array} with an array\n` +
                  (hasAvg(d)
                    ? `${avgText(d)} arrays per genome with an array on average (max ${d.max_arrays}, total ${d.total_arrays})`
                    : "no arrays")}
              </title>
              <rect x={x} y={topAll} width={barW} height={Math.max(innerHeight - topAll, 0)} fill={COLOR_ALL} />
              <rect x={x} y={topWith} width={barW} height={Math.max(innerHeight - topWith, 0)} fill={COLOR_WITH_ARRAY} />
              {/* average arrays per genome (0 when there are none), reading upwards from just above the bar pair */}
              {labelled && (
                <text
                  transform={`translate(${cx} ${topAll - 6}) rotate(-90)`}
                  dy=".35em"
                  fontSize={fontSize}
                  fill="#000000"
                  textAnchor="start"
                  fontFamily={FONT}
                >
                  {avgText(d)}
                </text>
              )}
              {/* species name, hanging below the axis */}
              {labelled && (
                <text
                  transform={`translate(${cx} ${innerHeight + 8}) rotate(-90)`}
                  dy=".35em"
                  fontSize={fontSize}
                  fill="#000000"
                  textAnchor="end"
                  fontFamily={FONT}
                >
                  {nameOf(d)}
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

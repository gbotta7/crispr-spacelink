"use client";

import { useEffect, useRef, useState } from "react";

const HEIGHT = 320; // empty-state height, and the reference the bar area below is derived from (the taxa graph beside the charts takes its height from them)
const MARGIN = { top: 10, right: 10, bottom: 120, left: 70 };
// The bars area keeps this height whatever the labels need, so charts shown
// side by side keep their axes level.
const BAR_AREA = HEIGHT - MARGIN.top - MARGIN.bottom;
const BAR_FRACTION = 0.5; // of a category's slot
const MAX_BAR_W = 22; // px
const LABEL_FONT = 12;
const LABEL_CHAR_W = LABEL_FONT * 0.6; // one character of the monospace font
const LABEL_ANGLE = 40; // degrees; labels hang down-left from just under the axis

export default function BarChart({ data, xKey, yKey, color = "#5ec9bb" }) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(480);

  // Measure the container's actual rendered width instead of assuming a fixed size.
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

  return (
    <div ref={containerRef} style={{ width: "100%" }}>
      {!data || data.length === 0 ? (
        <div className="bar-chart-empty" style={{ height: HEIGHT }}>
          No data to chart yet.
        </div>
      ) : (
        <BarChartSvg data={data} xKey={xKey} yKey={yKey} color={color} width={width} />
      )}
    </div>
  );
}

// Heckbert's "nice numbers" algorithm — the same idea matplotlib/d3 use
function niceNumber(range, round) {
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}

export function computeNiceTicks(maxValue, tickCount) {
  const rawStep = niceNumber(maxValue / Math.max(1, tickCount - 1), true);
  // Counts are always non-negative integers, so clamp to whole numbers.
  const step = Math.max(1, rawStep);
  const niceMax = Math.ceil(maxValue / step) * step;
  return { niceMax, step };
}

function BarChartSvg({ data, xKey, yKey, color, width }) {
  const innerWidth = width - MARGIN.left - MARGIN.right;
  const innerHeight = BAR_AREA;

  // Room for the rotated labels = what the longest one really occupies
  // below the axis (a label of length L, tilted by the angle, reaches
  // L * sin(angle) down from where it starts, 16px under the axis), plus a
  // few px of air. Reserving a fixed 120px instead left a band of dead
  // whitespace under the chart whenever the labels were shorter than that,
  // which made the gap to whatever comes next look larger than elsewhere.
  const longestLabel = Math.max(...data.map((d) => String(d[xKey]).length));
  const labelSpace = Math.ceil(16 + Math.sin((LABEL_ANGLE * Math.PI) / 180) * longestLabel * LABEL_CHAR_W + 3);
  // The number above each bar is written vertically (like the averages in the
  // arrays chart), so a narrow chart doesn't have to fit a horizontal 7-digit
  // number over every bar. Room above the bars for the longest one: the top
  // margin grows with the number of digits instead of being a fixed 10px.
  const longestValue = Math.max(...data.map((d) => String(d[yKey]).length));
  const top = Math.max(MARGIN.top, Math.ceil(longestValue * LABEL_CHAR_W + 14));
  const height = top + innerHeight + labelSpace;
  const rawMax = Math.max(1, ...data.map((d) => d[yKey]));

  const TICK_COUNT = 4;
  const { niceMax, step } = computeNiceTicks(rawMax, TICK_COUNT);

  // The tallest bar may reach the top of the plot: its number stands in the margin above (see `top`).
  const domainMax = niceMax;
  const yScale = (v) => innerHeight - (v / domainMax) * innerHeight;

  // Each category gets an equal slot and its bar sits centred in it. The bar is
  // at most BAR_FRACTION of the slot and never wider than MAX_BAR_W, so a chart
  // with few categories doesn't get a couple of enormous bars (it used to be half
  // the slot, however wide: over 100px for a two-bar chart).
  const slot = innerWidth / data.length;

  const tickValues = Array.from({ length: Math.round(niceMax / step) + 1 }, (_, i) => i * step);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      className="bar-chart"
      preserveAspectRatio="none"
    >
      <g transform={`translate(${MARGIN.left} ${top})`}>
        {tickValues.map((tv, i) => {
          const y = yScale(tv);
          return (
            <g key={i}>
              <line x1={0} x2={innerWidth} y1={y} y2={y} stroke="#e2e7e8" strokeWidth={1} />
              <text x={-8} y={y + 4} fontSize={13} fill="#000000" textAnchor="end" fontFamily="JetBrains Mono, monospace">
                {tv}
              </text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const barTop = yScale(d[yKey]);
          const barHeight = innerHeight - barTop;
          const w = Math.min(MAX_BAR_W, slot * BAR_FRACTION);
          const x = i * slot + (slot - w) / 2;
          return (
            <g key={d[xKey]}>
              <rect
                x={x}
                y={barTop}
                width={Math.max(w, 2)}
                height={Math.max(barHeight, 0)}
                fill={color}
                rx={2}
              />
              <text
                x={x + w / 2}
                y={innerHeight + 16}
                fontSize={LABEL_FONT}
                fill="#000000"
                textAnchor="end"
                fontFamily="JetBrains Mono, monospace"
                transform={`rotate(-${LABEL_ANGLE} ${x + w / 2} ${innerHeight + 16})`}
              >
                {d[xKey]}
              </text>
              <text
                transform={`translate(${x + w / 2} ${barTop - 6}) rotate(-90)`}
                dy=".35em"
                fontSize={12}
                fill="#000000"
                textAnchor="start"
                fontFamily="JetBrains Mono, monospace"
              >
                {d[yKey]}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

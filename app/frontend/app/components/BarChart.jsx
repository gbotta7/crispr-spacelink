"use client";

import { useEffect, useRef, useState } from "react";

const HEIGHT = 260;
const MARGIN = { top: 10, right: 10, bottom: 120, left: 70 };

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

function computeNiceTicks(maxValue, tickCount) {
  const rawStep = niceNumber(maxValue / Math.max(1, tickCount - 1), true);
  // Counts are always non-negative integers, so clamp to whole numbers.
  const step = Math.max(1, rawStep);
  const niceMax = Math.ceil(maxValue / step) * step;
  return { niceMax, step };
}

function BarChartSvg({ data, xKey, yKey, color, width }) {
  const innerWidth = width - MARGIN.left - MARGIN.right;
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const rawMax = Math.max(1, ...data.map((d) => d[yKey]));

  const TICK_COUNT = 4;
  const { niceMax, step } = computeNiceTicks(rawMax, TICK_COUNT);

  // Scale bars against a domain a bit taller than niceMax so the tallest bar's value label always has clear room above it.
  const domainMax = niceMax + step * 0.3;
  const yScale = (v) => innerHeight - (v / domainMax) * innerHeight;

  const barWidth = innerWidth / data.length;
  const barGap = Math.max(barWidth * 0.5, 14);

  const tickValues = Array.from({ length: Math.round(niceMax / step) + 1 }, (_, i) => i * step);

  return (
    <svg
      viewBox={`0 0 ${width} ${HEIGHT}`}
      width="100%"
      height={HEIGHT}
      className="bar-chart"
      preserveAspectRatio="none"
    >
      <g transform={`translate(${MARGIN.left} ${MARGIN.top})`}>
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
          const x = i * barWidth + barGap / 2;
          const w = barWidth - barGap;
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
                fontSize={12}
                fill="#000000"
                textAnchor="end"
                fontFamily="JetBrains Mono, monospace"
                transform={`rotate(-40 ${x + w / 2} ${innerHeight + 16})`}
              >
                {d[xKey]}
              </text>
              <text
                x={x + w / 2}
                y={barTop - 6}
                fontSize={12}
                fill="#000000"
                textAnchor="middle"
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

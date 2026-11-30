"use client";

import { useLayoutEffect, useRef, useState } from "react";

const MARGIN = 6; // px kept clear between the tooltip and the canvas edge
const GAP = 8; // px between the tooltip and the node it names

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * The label that appears while the pointer is over a node of a graph.
 *
 * It always stays inside the graph's canvas, which clips whatever sticks out of
 * it. It is centred over the node, then: shifted sideways if it would cross the
 * left or right edge, put BELOW the node if there is no room above it, and kept
 * clear of the bottom edge too. Text wider than the canvas wraps instead of
 * running off it.
 *
 * `x` is the node's centre, `top`/`bottom` its upper and lower edge (all in the
 * canvas's own pixels, i.e. already including any zoom and pan), and
 * `width`/`height` the canvas's size. The box is measured before it is painted,
 * so it never flashes in the wrong place.
 */
export default function NodeTooltip({ x, top, bottom, width, height, label, pinned = false, action }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = clamp(x - w / 2, MARGIN, width - w - MARGIN);
    let y = top - GAP - h; // above the node...
    if (y < MARGIN) y = bottom + GAP; // ...unless that leaves the canvas: then below it
    y = clamp(y, MARGIN, height - h - MARGIN);
    setPos((prev) => (prev && prev.left === left && prev.top === y ? prev : { left, top: y }));
  }, [x, top, bottom, width, height, label, pinned]);

  return (
    <div
      ref={ref}
      className={"node-tooltip node-tooltip-fitted" + (pinned ? " node-tooltip-pinned" : "")}
      style={{
        left: pos ? pos.left : 0,
        top: pos ? pos.top : 0,
        maxWidth: Math.max(0, width - 2 * MARGIN),
        visibility: pos ? "visible" : "hidden",
      }}
    >
      {label}
      {pinned && action && (
        <button type="button" className="node-tooltip-action" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

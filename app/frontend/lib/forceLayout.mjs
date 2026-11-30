import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";

// The force layout of the genome network. It is used in two places, with the same code and therefore
// the same look: by the Web Worker (app/components/forceWorker.js), which lays out a network in the
// browser, and by scripts/precompute-layouts.mjs, which lays out the unfiltered networks once, at
// release time, so the browser does not have to.

// --- Layout tuning ------------------------------------------------------
// The goals: tight communities with visible gaps between them, compact
// hubs instead of huge starbursts, and an overall footprint that stays on
// screen. The knobs below are the ones worth playing with.

// Edges: short rest length so linked genomes sit close together.
const LINK_DISTANCE = 30; // px, for every edge

// Repulsion scales with degree. Leaves barely push (so a hub's many leaves
// stay packed around it), hubs push harder (so separate communities get
// room). charge = -(BASE + PER_SQRT_DEGREE * sqrt(degree)).
const CHARGE_BASE = 12;
const CHARGE_PER_SQRT_DEGREE = 5;
// Local repulsion only. Long-range repulsion is what makes a layout sprawl.
const CHARGE_DISTANCE_MAX = 250;
// Barnes-Hut accuracy trade-off (higher = faster, slightly less accurate).
const CHARGE_THETA = 0.9;

// Only prevents overlap; it is NOT a spacing force. A large value here was
// what produced the even, uniform scatter.
const COLLIDE_RADIUS = 6;

// Weak pull of every node toward the centre, so disconnected-ish parts of
// the main graph and long spokes don't drift away.
const GRAVITY = 0.02;

// Stronger pull for the small disconnected clusters toward their anchor
// beside the main graph.
const SIDE_GRAVITY = 0.12;
const SIDE_MARGIN = 70;

// Cooling: lower alphaDecay = slower cooling = better converged layout.
// The simulation runs until it has actually settled (alpha < alphaMin),
// bounded by MAX_TICKS as a safety net.
const ALPHA_DECAY = 0.015;
const MAX_TICKS = 1000;

// --- How the number of hits between two genomes shapes the layout --------
// Every edge has the same rest length. The ONE thing that depends on the
// number of hits is how hard an edge pulls its two genomes together, strictly
// linear in the hits: like a spring whose stiffness is the hit count. So the
// more hits, the closer the two genomes end up.
//
// The pull of an edge is FLOOR + (1 - FLOOR) * (hits / hits of the heaviest
// edge): 1 for the heaviest edge in the current graph, less for lighter ones,
// in a straight line in between.
//
// With a floor of 0 the pull is strictly proportional to the hits, and then
// an edge with one hit next to one with hundreds barely pulls at all: genomes
// held together only by light edges drift apart and communities dissolve into
// a uniform scatter. A small floor lets every edge still hold its genomes
// together, at the price of a milder contrast between light and heavy.
// Set 0 for strictly proportional.
const LINK_STRENGTH_FLOOR = 0.25;

function linkStrengthFor(maxWeight) {
  return (link) => LINK_STRENGTH_FLOOR + (1 - LINK_STRENGTH_FLOOR) * (link.weight / maxWeight);
}

function findComponents(nodeIds, links) {
  const parent = new Map();
  nodeIds.forEach((id) => parent.set(id, id));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  links.forEach((l) => union(l.source, l.target));

  const sizeByRoot = new Map();
  nodeIds.forEach((id) => {
    const r = find(id);
    sizeByRoot.set(r, (sizeByRoot.get(r) || 0) + 1);
  });

  let mainRoot = null;
  let mainSize = -1;
  sizeByRoot.forEach((size, root) => {
    if (size > mainSize) {
      mainSize = size;
      mainRoot = root;
    }
  });

  return { find, mainRoot };
}

function bboxOf(simNodes) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  simNodes.forEach((n) => {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  });
  if (!isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  return { minX, maxX, minY, maxY };
}

// Stores each node's degree (within the given links) on the node itself.
function assignDegrees(simNodes, links) {
  const byId = new Map(simNodes.map((n) => [n.id, n]));
  simNodes.forEach((n) => {
    n.degree = 0;
  });
  links.forEach((l) => {
    const s = byId.get(l.source);
    const t = byId.get(l.target);
    if (s) s.degree += 1;
    if (t) t.degree += 1;
  });
}

// Builds a simulation with the shared forces and runs it until it settles.
function layout(simNodes, links, anchorX, anchorY, gravity, linkStrength) {
  if (simNodes.length === 0) return;

  assignDegrees(simNodes, links);

  const sim = forceSimulation(simNodes)
    .force(
      "link",
      forceLink(links).id((d) => d.id).distance(LINK_DISTANCE).strength(linkStrength)
    )
    .force(
      "charge",
      forceManyBody()
        .strength((d) => -(CHARGE_BASE + CHARGE_PER_SQRT_DEGREE * Math.sqrt(d.degree || 1)))
        .distanceMax(CHARGE_DISTANCE_MAX)
        .theta(CHARGE_THETA)
    )
    // forceX/forceY actually pull nodes inward; forceCenter only shifts the
    // centroid and does nothing to stop the layout from sprawling.
    .force("x", forceX(anchorX).strength(gravity))
    .force("y", forceY(anchorY).strength(gravity))
    .force("collide", forceCollide(COLLIDE_RADIUS))
    .alpha(1)
    .alphaDecay(ALPHA_DECAY)
    .stop();

  for (let i = 0; i < MAX_TICKS && sim.alpha() > sim.alphaMin(); i++) sim.tick();
}

// The whole layout: the main graph around the centre, small disconnected clusters beside it.
// Pure function (no Worker, no DOM), so the browser's worker and the release script give the same result.
export function computeForceLayout({ nodes, edges, width, height }) {

  const allSimNodes = nodes.map((n) => ({ id: n.id }));
  const allSimLinks = edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight ?? 1 }));
  // One scale for the whole graph, so the main cluster and any small
  // disconnected ones are drawn to the same rule.
  const maxWeight = allSimLinks.reduce((m, l) => (l.weight > m ? l.weight : m), 1);
  const linkStrength = linkStrengthFor(maxWeight);
  const nodeIds = allSimNodes.map((n) => n.id);
  const { find, mainRoot } = findComponents(nodeIds, allSimLinks);

  const nodeById = new Map(allSimNodes.map((n) => [n.id, n]));

  const mainNodes = [];
  const otherNodes = [];
  allSimNodes.forEach((n) => {
    if (mainRoot !== null && find(n.id) === mainRoot) mainNodes.push(n);
    else otherNodes.push(n);
  });

  const mainIds = new Set(mainNodes.map((n) => n.id));
  const mainLinks = allSimLinks.filter((l) => mainIds.has(l.source) && mainIds.has(l.target));
  // Edges among a small disconnected cluster still pull on each other
  const otherIds = new Set(otherNodes.map((n) => n.id));
  const otherLinks = allSimLinks.filter((l) => otherIds.has(l.source) && otherIds.has(l.target));

  // --- Main graph: gravity toward the canvas centre ---
  layout(mainNodes, mainLinks, width / 2, height / 2, GRAVITY, linkStrength);

  // --- Everything else: same forces, but anchored beside the main graph's
  // bounding box instead of the canvas centre. This keeps a disconnected
  // node (or small disconnected cluster) from flying off arbitrarily far.
  if (otherNodes.length > 0) {
    const mainBBox = mainNodes.length > 0 ? bboxOf(mainNodes) : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    const anchorX = mainNodes.length > 0 ? mainBBox.maxX + SIDE_MARGIN : width / 2;
    const anchorY = mainNodes.length > 0 ? (mainBBox.minY + mainBBox.maxY) / 2 : height / 2;

    layout(otherNodes, otherLinks, anchorX, anchorY, SIDE_GRAVITY, linkStrength);
  }

  const positions = {};
  nodeById.forEach((n, id) => {
    positions[id] = { x: n.x, y: n.y };
  });

  return positions;
}

import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";

// A worker doesn't have that constraint — it can take as long as it
// needs without the page becoming unresponsive, since nothing here
// shares a thread with rendering, input handling, or anything else.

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

function tickCountFor(n) {
  return Math.min(320, Math.ceil(Math.log2(n + 2) * 70));
}

self.onmessage = (e) => {
  const { nodes, edges, width, height } = e.data;

  const allSimNodes = nodes.map((n) => ({ id: n.id }));
  const allSimLinks = edges.map((e) => ({ source: e.source, target: e.target }));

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
  // Any edges among a small disconnected cluster still pull on each other in their own
  const otherIds = new Set(otherNodes.map((n) => n.id));
  const otherLinks = allSimLinks.filter((l) => otherIds.has(l.source) && otherIds.has(l.target));

  // --- Main graph: normal, full-strength forces, centered as usual ---
  if (mainNodes.length > 0) {
    const mainSim = forceSimulation(mainNodes)
      .force("link", forceLink(mainLinks).id((d) => d.id).distance(65).strength(1))
      .force("charge", forceManyBody().strength(-300).distanceMax(600))
      .force("center", forceCenter(width / 2, height / 2))
      .force("collide", forceCollide(13))
      .stop();

    const ticks = tickCountFor(mainNodes.length);
    for (let i = 0; i < ticks; i++) mainSim.tick();
  }

  // --- Everything else: same strength forces, but anchored beside the
  // main graph's bounding box instead of the canvas center. This is
  // what keeps a disconnected node (or small disconnected cluster)
  // from flying off arbitrarily far under normal repulsion
  if (otherNodes.length > 0) {
    const mainBBox = mainNodes.length > 0 ? bboxOf(mainNodes) : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    const SIDE_MARGIN = 70;
    const anchorX = mainNodes.length > 0 ? mainBBox.maxX + SIDE_MARGIN : width / 2;
    const anchorY = mainNodes.length > 0 ? (mainBBox.minY + mainBBox.maxY) / 2 : height / 2;

    const otherSim = forceSimulation(otherNodes)
      .force("link", forceLink(otherLinks).id((d) => d.id).distance(65).strength(1))
      .force("charge", forceManyBody().strength(-300).distanceMax(600))
      .force("x", forceX(anchorX).strength(0.12))
      .force("y", forceY(anchorY).strength(0.12))
      .force("collide", forceCollide(13))
      .stop();

    const ticks = tickCountFor(otherNodes.length);
    for (let i = 0; i < ticks; i++) otherSim.tick();
  }

  const positions = {};
  nodeById.forEach((n, id) => {
    positions[id] = { x: n.x, y: n.y };
  });

  self.postMessage({ positions });
};
// The layout of the genome network (the force layout itself is lib/forceLayout.mjs).
//
// A network is laid out either from a file made at release time (scripts/precompute-layouts.mjs, in
// public/layouts/), which is only a matter of reading positions, or, if there is no such file for it
// (a query's network, new data...), by the force layout in a Web Worker. Either way the result is kept
// here, and the code is not tied to the network page, so it can be started when the website loads
// (see networkPreload.js) and for the plasmid network while the other one is shown.

const NO_EDGES = [];
const LAYOUT_WIDTH = 1200; // px, the space the layout is worked out in (independent of the panel)
const LAYOUT_HEIGHT = 760; // (scripts/precompute-layouts.mjs uses the same two numbers)

// Finished layouts, keyed by the `nodes` array they were computed for (a WeakMap, so entries disappear
// with their data). Module state: it survives leaving the page, because the page gets the very same
// network object back from the view cache (lib/viewCache.js) when you return. Nothing here survives a
// full reload.
export const layoutCache = new WeakMap(); // nodes -> { positions }
const layoutPending = new WeakMap(); // nodes -> Promise, a layout that is being worked out right now

// The precomputed file of one of the two unfiltered networks, as a promise of its contents (null if there
// is none). One request per file per page load: asking again returns the same promise, so it can be
// started as early as the page loads (see networkPreload.js) and joined by whoever needs it later.
const fileRequests = new Map(); // plasmidOnly -> Promise
export function fetchPrecomputedLayout(plasmidOnly) {
  const key = !!plasmidOnly;
  let request = fileRequests.get(key);
  if (!request) {
    request = fetch(`/layouts/network${key ? "-plasmid" : ""}.json`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((file) => {
        if (!file) fileRequests.delete(key); // a failure is not remembered, the next ask tries again
        return file;
      });
    fileRequests.set(key, request);
  }
  return request;
}

// The file's positions as { id: {x, y} } if the file is for exactly this network (same number of nodes
// and edges, a position for every node), otherwise null: a stale file must never draw a wrong graph.
function positionsFromFile(file, nodes, edges) {
  if (!file || !file.positions || file.nodes !== nodes.length || file.edges !== edges.length) return null;
  const positions = {};
  for (const n of nodes) {
    const p = file.positions[n.id];
    if (!p) return null;
    positions[n.id] = { x: p[0], y: p[1] };
  }
  return positions;
}

function runForceLayout(nodes, edges) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../app/components/forceWorker.js", import.meta.url));
    worker.onmessage = (e) => {
      worker.terminate();
      resolve(e.data.positions);
    };
    worker.onerror = (err) => {
      worker.terminate();
      reject(err);
    };
    worker.postMessage({
      nodes: nodes.map((n) => ({ id: n.id })),
      edges: edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight })),
      width: LAYOUT_WIDTH,
      height: LAYOUT_HEIGHT,
    });
  });
}

// The layout of a network: reused if it is already done, shared if it is being worked out (so asking
// twice never starts a second worker), otherwise taken from `precomputed` (a promise of the file from
// fetchPrecomputedLayout, only for the unfiltered networks) when that fits, or else computed.
export function computeLayout(nodes, edges, precomputed = null) {
  const cached = layoutCache.get(nodes);
  if (cached) return Promise.resolve(cached.positions);
  const running = layoutPending.get(nodes);
  if (running) return running;

  const edgeList = edges ?? NO_EDGES;
  const promise = Promise.resolve(precomputed)
    .then((file) => positionsFromFile(file, nodes, edgeList) ?? runForceLayout(nodes, edgeList))
    .then((positions) => {
      layoutCache.set(nodes, { positions });
      return positions;
    });
  layoutPending.set(nodes, promise);
  const done = () => layoutPending.delete(nodes);
  promise.then(done, done);
  return promise;
}

// The layout of a network as the server sent it. The unfiltered answers (filter_key "initial") are the
// ones the precomputed files are for, so those use the file of their variant; anything else (a query's or
// a taxon selection's network) is laid out here. A file that turns out not to fit is ignored (see
// positionsFromFile), so asking for it is always safe. This is what the page and the preload both call,
// so the very same layout (and the very same worker, if one is needed) is shared between them.
export function computeNetworkLayout(data) {
  const precomputed = data.filter_key === "initial" ? fetchPrecomputedLayout(data.plasmid_only) : null;
  return computeLayout(data.nodes, data.edges, precomputed);
}

// Starts laying out a network that has been loaded but is not on screen (yet). Does nothing if it is
// already laid out or being laid out.
export function precomputeNetworkLayout(data) {
  if (!data?.nodes?.length) return;
  computeNetworkLayout(data).catch(() => {});
}

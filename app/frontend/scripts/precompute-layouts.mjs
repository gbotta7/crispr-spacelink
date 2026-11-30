// Lays out the two unfiltered genome networks ("All contigs" and "Plasmids") once, so that the website
// can draw them as soon as it has their data, without running the layout in the browser.
//
//   1. start the backend (it must be serving the data you are about to deploy),
//   2. run   npm run precompute-layouts   (BACKEND_URL defaults to http://localhost:8000),
//   3. build / deploy the frontend (the files in public/layouts/ are served as they are).
//
// Run it again whenever the data, or PANBAC_MAX_GRAPH_NODES, changes. The browser checks a file against
// the network it received (same genomes, same number of edges) and silently falls back to laying the
// network out itself if they do not match, so a stale file can never draw a wrong graph.

import { mkdir, writeFile } from "node:fs/promises";
import { computeForceLayout } from "../lib/forceLayout.mjs";

const BACKEND_URL = (process.env.BACKEND_URL || "http://localhost:8000").replace(/\/$/, "");
const OUT_DIR = new URL("../public/layouts/", import.meta.url);
// The space the browser lays networks out in (lib/networkLayout.js): keep the two in step.
const LAYOUT_WIDTH = 1200;
const LAYOUT_HEIGHT = 760;

const init = await fetch(`${BACKEND_URL}/api/session/init`);
if (!init.ok) throw new Error(`Backend answered ${init.status} to /api/session/init`);
const setCookies = init.headers.getSetCookie ? init.headers.getSetCookie() : [init.headers.get("set-cookie") ?? ""];
const cookie = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");

await mkdir(OUT_DIR, { recursive: true });

for (const [file, query] of [["network.json", ""], ["network-plasmid.json", "?plasmid_only=true"]]) {
  const t0 = Date.now();
  const res = await fetch(`${BACKEND_URL}/api/network${query}`, { headers: { cookie } });
  if (!res.ok) throw new Error(`Backend answered ${res.status} to /api/network${query}`);
  const net = await res.json();
  const nodes = net.nodes ?? [];
  const edges = net.edges ?? [];

  const positions = computeForceLayout({
    nodes: nodes.map((n) => ({ id: n.id })),
    edges: edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight })),
    width: LAYOUT_WIDTH,
    height: LAYOUT_HEIGHT,
  });

  // Compact: { id: [x, y] }, rounded to a tenth of a pixel.
  const compact = {};
  for (const id in positions) compact[id] = [Math.round(positions[id].x * 10) / 10, Math.round(positions[id].y * 10) / 10];
  await writeFile(new URL(file, OUT_DIR), JSON.stringify({ nodes: nodes.length, edges: edges.length, positions: compact }));
  console.log(`${file}: ${nodes.length} nodes, ${edges.length} edges, laid out in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

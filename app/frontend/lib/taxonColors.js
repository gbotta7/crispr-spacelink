// The colour of a genus or species, shared by the genome network and the
// genus/species graph so a taxon looks the same in both.
//
// A colour is picked by the taxon's position in an ORDER LIST, which the
// server fixes for the whole dataset (see taxon_graph.build_color_order) and
// sends with every network and graph answer. It never depends on which taxa
// happen to be on screen, so a query that narrows the network doesn't recolour
// anything.

export const PALETTE = [
  "#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231",
  "#911eb4", "#46f0f0", "#f032e6", "#bcf60c", "#fabebe",
  "#008080", "#e6beff", "#9a6324", "#fffac8", "#800000",
  "#aaffc3", "#808000", "#ffd8b1", "#000075", "#808080",
  "#ffffff", "#000000",
];

// Beyond the curated list, generate colors indefinitely for many genera
const GOLDEN_ANGLE = 137.508;

// name -> colour for a whole order list, worked out once (colorForOrg looks the
// name up with indexOf, which is too slow to call for every taxon of a big list).
export function buildColorMap(orgList) {
  const map = {};
  orgList.forEach((org, idx) => {
    map[org] = idx < PALETTE.length ? PALETTE[idx] : `hsl(${((idx * GOLDEN_ANGLE) % 360).toFixed(1)}, 62%, 42%)`;
  });
  return map;
}

export function colorForOrg(org, orgList) {
  const idx = orgList.indexOf(org);
  if (idx === -1) return "#8a9598";
  if (idx < PALETTE.length) return PALETTE[idx];
  const hue = (idx * GOLDEN_ANGLE) % 360;
  return `hsl(${hue.toFixed(1)}, 62%, 42%)`;
}

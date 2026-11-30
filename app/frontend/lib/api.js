const BASE = "/api";

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include", // always send/receive the session cookie
    headers: options.body instanceof FormData ? {} : { "Content-Type": "application/json" },
    ...options,
  });

  let payload = null;
  const text = await res.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!res.ok) {
    const detail = payload && payload.detail ? payload.detail : `Request failed (${res.status})`;
    throw new ApiError(detail, res.status);
  }
  return payload;
}

export const api = {
  initSession: () => request("/session/init"),

  runQuery: (sql) => request("/query", { method: "POST", body: JSON.stringify({ sql }) }),
  clearQuery: () => request("/query", { method: "DELETE" }),
  queryCsvUrl: () => `${BASE}/query/csv`,

  getNetwork: (plasmidOnly = false) =>
    request(plasmidOnly ? "/network?plasmid_only=true" : "/network"),
  getFeatureTypeChart: () => request("/charts/feature-types"),
  getPhageChart: () => request("/charts/phage"),
  getArrayChart: () => request("/charts/arrays"),
  getTaxonGraph: () => request("/charts/taxon-graph"),
  // Just what a query adds to the genus/species graph (the graph itself never changes).
  getTaxonGraphSelected: () => request("/charts/taxon-graph/selected"),
  getTaxa: () => request("/taxa"),
  getSelection: () => request("/selection"),
  setSelection: (selection) => request("/selection", { method: "PUT", body: JSON.stringify(selection) }),
  getGenomes: () => request("/genomes"),
  getGenomeContigs: (fname) => request(`/genomes/${encodeURIComponent(fname)}/contigs`),
  getGenomeGini: (fname) => request(`/genomes/${encodeURIComponent(fname)}/gini`),
  getGenomeHits: (fname, contigId) =>
    request(`/genomes/${encodeURIComponent(fname)}/contigs/${encodeURIComponent(contigId)}/hits`),
  getGenomeFeatures: (fname, contigId) =>
    request(`/genomes/${encodeURIComponent(fname)}/contigs/${encodeURIComponent(contigId)}/features`),
  getGenomeArrays: (fname, contigId) =>
    request(`/genomes/${encodeURIComponent(fname)}/contigs/${encodeURIComponent(contigId)}/arrays`),
};

export { ApiError };

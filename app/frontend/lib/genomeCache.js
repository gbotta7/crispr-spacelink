// What the genome browser has loaded and been left showing, kept for as long
// as the browser tab lives. Like lib/viewCache.js for the network page, it is
// module state: it survives client-side navigation (going to /network and
// coming back unmounts the page, but not this) and is empty again after a full
// reload, which is the only time the genome browser should start over.
//
// It remembers:
//   * which genome and contig were selected;
//   * for each contig visited, its loaded tracks (hits and annotations), so
//     coming back needs no request. Kept least-recently-used and bounded,
//     because a big contig's annotations are large;
//   * for each contig visited, the zoom window the user left it at. Two
//     numbers, so never evicted: even a contig whose tracks have been dropped
//     is reopened where it was left;
//   * the two lists the pickers fetch (all genomes; the contigs of a genome).
//
// Unlike the network page's data, none of this depends on the query or taxon
// selection (the genome browser always shows the whole dataset's hits on a
// contig), so there is no filter key to keep it honest: it never goes stale.

const MAX_TRACK_SETS = 8; // contigs whose tracks are kept; the oldest visited is dropped first

// The selection the page was left on.
export const ui = { species: "", fname: "", contigId: null };

// Whether this page load's starting selection has been decided yet. It is
// decided once, the first time the genome page is shown after the page was
// loaded (see startingSelection in app/genome/page.js); later visits simply
// find the selection above as it was left.
export const start = { decided: false };

let genomes; // the species -> filenames list (a single entry)
const contigsByGenome = new Map(); // fname -> contigs list
const tracks = new Map(); // "fname:contigId" -> loaded tracks; insertion order = least recently used first
const windows = new Map(); // "fname:contigId" -> [start, end], the zoom window left on that contig
const pending = new Map(); // in-flight requests, so asking twice shares one

const trackKey = (fname, contigId) => `${fname}:${contigId}`;

// Shares one request among everyone asking for `key` while it is in flight,
// and stores the answer with `store`. A failure is not remembered.
function memoise(key, fetcher, store) {
  const inflight = pending.get(key);
  if (inflight) return inflight;
  const request = fetcher().then(
    (value) => {
      pending.delete(key);
      store(value);
      return value;
    },
    (error) => {
      pending.delete(key);
      throw error;
    }
  );
  pending.set(key, request);
  return request;
}

// --- the pickers' lists ---------------------------------------------------
export function peekGenomes() {
  return genomes;
}
export function loadGenomes(fetcher) {
  if (genomes !== undefined) return Promise.resolve(genomes);
  return memoise("genomes", fetcher, (value) => {
    genomes = value;
  });
}

export function peekContigs(fname) {
  return contigsByGenome.get(fname);
}
export function loadContigs(fname, fetcher) {
  const hit = contigsByGenome.get(fname);
  if (hit !== undefined) return Promise.resolve(hit);
  return memoise(`contigs:${fname}`, fetcher, (value) => contigsByGenome.set(fname, value));
}

// --- a genome's Gini index --------------------------------------------------
// One small object per genome, kept for the life of the tab (it never changes).
const ginis = new Map(); // fname -> { gini, n_hits, ... }
export function peekGini(fname) {
  return ginis.get(fname);
}
export function loadGini(fname, fetcher) {
  const hit = ginis.get(fname);
  if (hit !== undefined) return Promise.resolve(hit);
  return memoise(`gini:${fname}`, fetcher, (value) => ginis.set(fname, value));
}

// --- a contig's tracks ----------------------------------------------------
// Peeking counts as a visit: the contig moves to the "most recent" end.
export function peekTracks(fname, contigId) {
  const key = trackKey(fname, contigId);
  const hit = tracks.get(key);
  if (hit !== undefined) {
    tracks.delete(key);
    tracks.set(key, hit);
  }
  return hit;
}
export function loadTracks(fname, contigId, fetcher) {
  const hit = peekTracks(fname, contigId);
  if (hit !== undefined) return Promise.resolve(hit);
  const key = trackKey(fname, contigId);
  return memoise(`tracks:${key}`, fetcher, (value) => {
    tracks.set(key, value);
    while (tracks.size > MAX_TRACK_SETS) {
      tracks.delete(tracks.keys().next().value); // the least recently used
    }
  });
}

// --- the zoom window left on a contig ---------------------------------------
export function getWindow(fname, contigId) {
  return windows.get(trackKey(fname, contigId));
}
export function setWindow(fname, contigId, range) {
  windows.set(trackKey(fname, contigId), range);
}

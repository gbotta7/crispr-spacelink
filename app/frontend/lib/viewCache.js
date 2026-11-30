// What the network page has loaded, kept for as long as the browser tab
// lives. It is module state, so it survives client-side navigation (going to
// /genome and coming back unmounts the page, but not this) and is empty again
// after a full reload, which is exactly when the server also drops the filter
// and the initial page is what should show.
//
// Everything is filed under a "filter key" that the server hands out (see
// Session.filter_key): "initial" while nothing narrows the views, otherwise a
// name for the query / taxon selection in force. Two things are always kept:
//
//   * the INITIAL pages (key "initial"): network (both plasmid variants) and
//     all three charts for the unfiltered dataset, never evicted;
//   * the LAST query: whatever was loaded under the filter now in force. When
//     a newer query (or selection) replaces it, the older one is dropped.
//
// So switching pages and back shows the last query instantly, clearing the
// query shows the initial pages instantly, and a reload starts from the
// initial pages.

export const INITIAL = "initial";

// key -> { values: Map(resource -> payload), pending: Map(resource -> Promise) }
const slots = new Map();
let currentKey = INITIAL;

// Small pieces of page state to hand back as the user left them.
export const ui = {
  taxonLevel: "genus", // the genus/species graph's level
  networkColorBy: "genus", // what the network colours its genomes by (independent of the level above)
  plasmidOnly: false,
  selection: { genera: [], species: [], phyla: [] },
};

function slotFor(key) {
  let slot = slots.get(key);
  if (!slot) {
    slot = { values: new Map(), pending: new Map() };
    slots.set(key, slot);
  }
  return slot;
}

export function getCurrentKey() {
  return currentKey;
}

// Declares which filter is now in force. Keeps the initial pages and this
// one, drops any other filter's data (the previous query).
export function setCurrentKey(key) {
  currentKey = key;
  for (const k of [...slots.keys()]) {
    if (k !== INITIAL && k !== key) slots.delete(k);
  }
}

// The payload if it has already arrived, else undefined. Synchronous, so a
// page can start out showing it instead of flashing empty first.
export function peek(key, resource) {
  return slots.get(key)?.values.get(resource);
}

// The payload for (key, resource): straight from the store if it is there,
// otherwise fetched with `fetcher` (once, even if asked for twice while the
// request is in flight) and then stored.
export function load(key, resource, fetcher) {
  const hit = peek(key, resource);
  if (hit !== undefined) return Promise.resolve(hit);

  const slot = slotFor(key);
  const inflight = slot.pending.get(resource);
  if (inflight) return inflight;

  const request = fetcher().then(
    (value) => {
      slot.pending.delete(resource);
      // Every data response says which filter it was answered under. Trust
      // that over the key it was asked under: if the filter moved on in
      // between (another tab, a racing request), file it where it belongs,
      // and only if that is a state we still keep.
      const actual = value?.filter_key ?? key;
      if (actual === key) {
        if (slots.get(key) === slot) slot.values.set(resource, value); // not if the slot was evicted meanwhile
      } else if (actual === INITIAL || actual === currentKey) {
        slotFor(actual).values.set(resource, value);
      }
      return value;
    },
    (error) => {
      slot.pending.delete(resource); // a failure is not remembered; the next attempt retries
      throw error;
    }
  );
  slot.pending.set(resource, request);
  return request;
}

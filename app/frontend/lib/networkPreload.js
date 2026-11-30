// Gets the genome network ready as soon as the website loads, for both views ("All contigs" and
// "Plasmids"), in two steps that overlap:
//
//   1. preloadLayoutFiles(): the precomputed layouts (public/layouts/*.json) are plain static files that
//      need no session, so they start downloading the moment the app mounts, in parallel with the session
//      being initialised.
//   2. preloadNetworks(): once the session exists, each network's data is fetched in the background, and
//      as soon as it arrives its layout is read out of the file from step 1 (see networkLayout.js).
//
// So by the time the network page asks for its data it finds it loaded (or joins the request that is
// still running), and its layout is already done or about to be: nothing is done twice.
//
// It goes through the view cache and the layout cache, so the page asks for the very same data.

import { api } from "./api.js";
import * as viewCache from "./viewCache.js";
import { fetchPrecomputedLayout, precomputeNetworkLayout } from "./networkLayout.js";

let filesStarted = false;
let networksStarted = false;

// The view the page opens on first goes first, so its file gets going first.
function viewOrder() {
  return viewCache.ui.plasmidOnly ? [true, false] : [false, true];
}

// Call as early as possible (it needs no session).
export function preloadLayoutFiles() {
  if (filesStarted) return;
  filesStarted = true;
  for (const plasmidOnly of viewOrder()) fetchPrecomputedLayout(plasmidOnly);
}

// Call once the session has been initialised (that is what resets the filter, so the networks asked
// for here are the unfiltered ones, filed under viewCache.INITIAL).
export function preloadNetworks() {
  if (networksStarted) return;
  networksStarted = true;
  preloadLayoutFiles(); // in case it was not called earlier; does nothing if it was
  for (const plasmidOnly of viewOrder()) {
    viewCache
      .load(viewCache.INITIAL, `network:${plasmidOnly}`, () => api.getNetwork(plasmidOnly))
      .then((data) => precomputeNetworkLayout(data))
      .catch(() => {}); // the page will ask again, and report the error if it persists
  }
}

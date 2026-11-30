import { computeForceLayout } from "../../lib/forceLayout.mjs";

// Runs in a Web Worker, so the layout can take as long as it needs without freezing the page: nothing
// here shares a thread with rendering or input. The layout itself (and its tuning knobs) is in
// lib/forceLayout.mjs.
self.onmessage = (e) => {
  self.postMessage({ positions: computeForceLayout(e.data) });
};

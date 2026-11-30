"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import { preloadLayoutFiles, preloadNetworks } from "../../lib/networkPreload.js";

export const DEFAULT_QUERY = "SELECT * FROM taxon_table LIMIT 100;";

const SessionContext = createContext(null);

/**
 * Lives in the root layout, so it is mounted once and survives
 * navigating between /network and /genome:
 *
 *  - the server session is initialised once per page load, not once per
 *    page (initialising resets the session's query result and taxon
 *    selection, which would silently undo your filter every time you
 *    changed page);
 *  - the query console's text, result table and status message are kept
 *    here, because the server keeps the filter that result produced, and
 *    coming back to /network should show the console that matches it.
 */
export function SessionProvider({ children }) {
  const [state, setState] = useState("pending"); // pending | ready | error
  const [error, setError] = useState(null);

  const [sql, setSql] = useState(DEFAULT_QUERY);
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState(null); // { kind: 'success'|'error', message }

  useEffect(() => {
    let cancelled = false;
    // The precomputed network layouts are static files: start downloading them right now, while the
    // session is still being set up.
    preloadLayoutFiles();
    (async () => {
      try {
        await api.initSession();
        // The session now exists and is unfiltered: fetch both networks (and lay them out from the
        // precomputed files) in the background, so the network page finds them ready. This is not tied
        // to `cancelled`: it is page-load work, and it is harmless if nothing ends up asking for it.
        preloadNetworks();
        if (!cancelled) setState("ready");
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : "Could not reach the server.");
          setState("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo(
    () => ({
      state,
      error,
      reportError: (message) => {
        setError(message);
      },
      queryUi: { sql, setSql, result, setResult, status, setStatus },
    }),
    [state, error, sql, result, status]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}

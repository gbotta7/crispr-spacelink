"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import { useSession } from "./SessionProvider.jsx";

export default function QueryConsole({ onResultChange, onQueryStart, resetToken = 0 }) {
  // The text, result table and status message live in the session
  // provider, not here, so they survive navigating to /genome and back:
  // the server keeps the filter this result produced, and the console
  // should still show what produced it.
  const {
    queryUi: { sql, setSql, result, setResult, status, setStatus },
  } = useSession();
  const [running, setRunning] = useState(false);
  const textareaRef = useRef(null);

  // The parent bumps resetToken when something else (the taxon selector)
  // takes over filtering. The server has already dropped this console's
  // result at that point; drop the stale table and message to match.
  const lastResetToken = useRef(resetToken);
  useEffect(() => {
    if (lastResetToken.current === resetToken) return;
    lastResetToken.current = resetToken;
    setResult(null);
    setStatus(null);
  }, [resetToken]);

  const run = async () => {
    setRunning(true);
    setStatus(null);
    // Fires immediately, before the (possibly long) query even starts.
    onQueryStart?.();
    try {
      const data = await api.runQuery(sql);
      setResult(data);
      setStatus({ kind: "success", message: `Query returned ${data.row_count} row(s).` });
    } catch (e) {
      const message = e instanceof ApiError ? e.message : "Query failed.";
      setStatus({ kind: "error", message: `Query failed: ${message}` });
    } finally {
      setRunning(false);
      // Always fires now, not just on success -- otherwise a failed query would leave the spinner (turned on above).
      onResultChange();
    }
  };

  const clear = async () => {
    onQueryStart?.();
    await api.clearQuery();
    setResult(null);
    setStatus(null);
    onResultChange();
  };

  const handleKeyDown = (e) => {
    const isRunShortcut = (e.metaKey || e.ctrlKey) && e.key === "Enter";
    if (isRunShortcut) {
      e.preventDefault();
      run();
    }
  };

  const downloadCsv = () => {
    window.open(api.queryCsvUrl(), "_blank");
  };

  return (
    <div className="console">
      <textarea
        ref={textareaRef}
        className="console-textarea"
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={handleKeyDown}
        spellCheck={false}
      />
      
      <div className="console-actions">
        <button className="btn btn-primary" onClick={run} disabled={running}>
          {running ? "Running…" : "Run query"}
        </button>
        <button className="btn" onClick={clear} disabled={running}>
          Clear result
        </button>
        {result && (
          <button className="btn" onClick={downloadCsv}>
            Download as CSV
          </button>
        )}
      </div>

      {status && (
        <div className={status.kind === "success" ? "success-banner" : "error-banner"} style={{ marginTop: 14 }}>
          {status.message}
        </div>
      )}

      {result && (
        <div className="result-table-wrap">
          <table className="result-table">
            <thead>
              <tr>
                {result.columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, i) => (
                <tr key={i}>
                  {result.columns.map((c) => (
                    <td key={c}>{row[c] === null ? "—" : String(row[c])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

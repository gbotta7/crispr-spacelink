"use client";

import { useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.js";

const DEFAULT_QUERY = "SELECT * FROM taxon_table LIMIT 100;";

export default function QueryConsole({ onResultChange, onQueryStart }) {
  const [sql, setSql] = useState(DEFAULT_QUERY);
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState(null); // { kind: 'success'|'error', message }
  const [running, setRunning] = useState(false);
  const textareaRef = useRef(null);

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
      <p className="console-hint">Cmd/Ctrl+Enter to run · only SELECT / WITH ... SELECT queries are allowed</p>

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

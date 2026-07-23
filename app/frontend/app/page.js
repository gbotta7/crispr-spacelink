"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api.js";
import NetworkGraph from "./components/NetworkGraph.jsx";
import StatsBar from "./components/StatsBar.jsx";
import BarChart from "./components/BarChart.jsx";
import QueryConsole from "./components/QueryConsole.jsx";
import PlotSpinner from "./components/PlotSpinner.jsx";

export default function Page() {
  const [sessionState, setSessionState] = useState("pending"); // pending | ready | error
  const [sessionError, setSessionError] = useState(null);

  const [network, setNetwork] = useState(null);
  const [featureChart, setFeatureChart] = useState(null);
  const [phageChart, setPhageChart] = useState(null);
  const [loadingViews, setLoadingViews] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await api.initSession();
        if (!cancelled) setSessionState("ready");
      } catch (e) {
        if (!cancelled) {
          setSessionError(e instanceof ApiError ? e.message : "Could not reach the server.");
          setSessionState("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshViews = useCallback(() => {
    setRefreshToken((t) => t + 1);
  }, []);
  const handleQueryStart = useCallback(() => {
    setLoadingViews(true);
  }, []);

  useEffect(() => {
    if (sessionState !== "ready") return;
    let cancelled = false;
    setLoadingViews(true);
    Promise.all([api.getNetwork(), api.getFeatureTypeChart(), api.getPhageChart()])
      .then(([net, feat, phage]) => {
        if (cancelled) return;
        setNetwork(net);
        setFeatureChart(feat);
        setPhageChart(phage);
      })
      .catch((e) => {
        if (!cancelled) {
          setSessionError(e instanceof ApiError ? e.message : "Failed to load data.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingViews(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionState, refreshToken]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <img src="/logo.svg" alt="Panbacgraph explorer" className="app-logo" />
      </header>

      {sessionState === "error" && <div className="error-banner">{sessionError}</div>}

      {sessionState === "ready" && (
        <>
          <section className="panel">
            <div className="panel-eyebrow">Network</div>
            {network?.warning && <div className="warning-banner">{network.warning}</div>}
            <div className="panel-caption-status-row">
              <p className="panel-caption" style={{ margin: 0 }}>
                {network?.filtered
                  ? `Showing only the ${network.selected_count} genomes matched by your last query, and edges between them`
                  : "Showing the full dataset"}
              </p>
              <div className="app-status">
                <span
                  className={
                    "status-dot " +
                    (sessionState === "ready" ? "" : sessionState === "error" ? "dot-error" : "dot-pending")
                  }
                />
                {sessionState === "ready" && "Connected"}
                {sessionState === "pending" && "Connecting…"}
                {sessionState === "error" && "Connection failed"}
              </div>
            </div>
            <div className="plot-wrap">
              <NetworkGraph data={network} />
              <PlotSpinner show={loadingViews} />
            </div>
            <StatsBar stats={network?.stats} />
          </section>

          <section className="panel">
            <div className="panel-eyebrow">Distribution</div>
            <div className="panel-row">
              <div>
                <p className="panel-caption">
                  {featureChart?.filtered
                    ? `Genome features hit by at least one CRISPR-spacer, for the ${featureChart.genome_count} queried genomes`
                    : `Genome features hit by at least one CRISPR-spacer, for all ${featureChart?.genome_count ?? 0} genomes in the dataset`}
                </p>
                <div className="plot-wrap">
                  <BarChart data={featureChart?.data} xKey="feature_type" yKey="count" color="#0C447C" />
                  <PlotSpinner show={loadingViews} />
                </div>
              </div>
              <div>
                <p className="panel-caption">Phage vs. non-phage gene hits.</p>
                <div className="plot-wrap">
                  <BarChart data={phageChart?.data} xKey="category" yKey="count" color="#0C447C" />
                  <PlotSpinner show={loadingViews} />
                </div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-eyebrow">Query</div>
            <QueryConsole onResultChange={refreshViews} onQueryStart={handleQueryStart} />
          </section>
        </>
      )}
    </div>
  );
}

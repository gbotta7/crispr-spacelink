"use client";

export default function PlotSpinner({ show }) {
  if (!show) return null;
  return (
    <div className="plot-spinner" role="status" aria-label="Computing">
      <span className="plot-spinner-ring" />
    </div>
  );
}

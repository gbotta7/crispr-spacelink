"use client";

export default function StatsBar({ stats }) {
  if (!stats) return null;
  if (stats.error) {
    return <p className="panel-caption">{stats.error}</p>;
  }

  const ratio = stats.internal_external_weight_ratio;
  const rSpecies = stats.species_assortativity;
  const rOrg = stats.genus_assortativity;
  const rPhylum = stats.phylum_assortativity;

  return (
    <div className="stat-strip">
      <div className="stat">
        <div className="stat-value">{stats.internal_weight}</div>
        <div className="stat-label">Internal edges' weight</div>
      </div>
      <div className="stat">
        <div className="stat-value">{stats.external_weight}</div>
        <div className="stat-label">External edges' weight</div>
      </div>
      <div className="stat">
        <div className="stat-value">{ratio !== null && ratio !== undefined ? `${ratio.toFixed(1)}×` : "—"}</div>
        <div className="stat-label">Internal ÷ external</div>
      </div>
      <div className="stat">
        <div className="stat-value">{rSpecies !== null && rSpecies !== undefined ? rSpecies.toFixed(3) : "n/a"}</div>
        <div className="stat-label">Species assortativity</div>
      </div>
      <div className="stat">
        <div className="stat-value">{rOrg !== null && rOrg !== undefined ? rOrg.toFixed(3) : "n/a"}</div>
        <div className="stat-label">Genus assortativity</div>
      </div>
      <div className="stat">
        <div className="stat-value">{rPhylum !== null && rPhylum !== undefined ? rPhylum.toFixed(3) : "n/a"}</div>
        <div className="stat-label">Phylum assortativity</div>
      </div>
    </div>
  );
}

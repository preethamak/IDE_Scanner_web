import Link from "next/link";
import { getPublicMetrics } from "@/lib/publicMetrics";
import styles from "./review.module.css";

export default async function TrustProof({ lastScan }: { lastScan: string | null }) {
  const metrics = await getPublicMetrics();
  const scanDate = lastScan && Number.isFinite(Date.parse(lastScan)) ? new Date(lastScan).toISOString().slice(0, 10) : null;
  const rows = [
    [metrics.exact_releases_analyzed, "Releases analyzed"],
    [metrics.high_risk_reviews, "High-risk reviews"],
    [metrics.block_decisions, "Block decisions"],
    [metrics.known_bad_artifacts, metrics.known_bad_artifacts === 1 ? "Known malicious package" : "Known malicious packages"],
  ] as const;
  return <section className={styles.metrics} aria-label="Registry statistics">
    <dl>{rows.map(([count, label]) => <div key={label}>
      <dt>{label}</dt><dd>{metrics.as_of && count !== null ? count.toLocaleString("en-US") : "—"}</dd>
    </div>)}</dl>
    <div>{metrics.as_of ? <span>
      Registry snapshot · {metrics.as_of.slice(0, 10)} UTC
      {scanDate ? <> · Preview scan date <time dateTime={scanDate}>{scanDate}</time></> : <> · Preview scan date unavailable</>}
      {" · Snapshot date is not scan freshness"}
    </span> : <span>Registry data unavailable</span>}
      <Link href="/status">Scan service status ↗</Link>
    </div>
  </section>;
}

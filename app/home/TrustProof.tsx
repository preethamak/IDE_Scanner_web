import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { getPublicMetrics } from "@/lib/publicMetrics";
import styles from "./authorityLanding.module.css";

export default async function TrustProof() {
  const metrics = await getPublicMetrics();
  const date = metrics.as_of && new Date(metrics.as_of);
  const stats = [
    [metrics.exact_releases_analyzed, "Releases analyzed", "/registry?view=history"],
    [metrics.high_risk_reviews, "High-risk reviews", "/metrics"],
    [metrics.block_decisions, "Block decisions", "/detections"],
    [metrics.known_bad_artifacts, "Known malicious packages", "/metrics"],
  ] as const;

  return (
    <section className={styles.trust} aria-label="Public registry metrics">
      <div>
        {stats.map(([value, label, href]) => (
          <Link href={href} key={label}>
            <strong>{date && value != null ? value.toLocaleString("en-US") : "—"}</strong>
            <span>{label} <ArrowUpRight size={14} aria-hidden="true" /></span>
          </Link>
        ))}
      </div>
      <footer>
        {date ? <time dateTime={date.toISOString()}>Registry snapshot · {date.toISOString().slice(0, 10)} UTC</time>
          : <span>Registry metrics temporarily unavailable</span>}
        <Link href="/metrics">Metric definitions</Link>
        <Link href="/benchmark">Benchmark</Link>
      </footer>
    </section>
  );
}

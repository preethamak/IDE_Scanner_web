"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, FileSearch, Layers3, ShieldCheck } from "lucide-react";
import styles from "./publishedReviewWorkbench.module.css";

type RecordView = {
  identity: string;
  scanDate: string | null;
  scanDateLabel: string | null;
  outcome: string;
  decision: "allow" | "review" | "block" | "incomplete";
  reason: string;
  coverage: number;
  capabilities: string[];
  completedSandbox: boolean;
  artifactHash: string;
  href: string;
};
const views = [{ label: "Review", icon: ShieldCheck }, { label: "Recorded capabilities", icon: Layers3 }] as const;
const prominent = ["filesystem", "network", "process execution"];

export default function PublishedReviewWorkbench({ record }: { record: RecordView | null }) {
  const [view, setView] = useState(0);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const recorded = record?.capabilities ?? [];
  const featured = [...prominent.filter((value) => recorded.includes(value)), ...recorded.filter((value) => !prominent.includes(value))].slice(0, 3);
  const tabId = (index: number) => id + "-tab-" + index;
  const panelId = (index: number) => id + "-panel-" + index;
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + views.length - 1) % views.length; break;
      case "ArrowRight": next = (index + 1) % views.length; break;
      case "Home": next = 0; break;
      case "End": next = views.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setView(next);
    tabs.current[next]?.focus();
  }

  return (
    <aside className={styles.workbench} aria-label="Public extension report" data-home-workbench>
      <header className={styles.titlebar}>
        <FileSearch size={17} aria-hidden="true" />
        <span>GuardRails Review</span>
        <span className={styles.publicLabel}>{record ? "Published scan" : "Scan unavailable"}</span>
      </header>
      {record ? <>
        <div className={styles.identity}>
          <h2><code>{record.identity}</code></h2>
          {record.scanDate && record.scanDateLabel
            ? <span>Scanned <time dateTime={record.scanDate}>{record.scanDateLabel}</time></span>
            : <span>Scan date unavailable</span>}
        </div>
        <div className={styles.summary}>
          <div>
            <strong className={styles.outcome} data-decision={record.decision}>{record.outcome}</strong>
            <span className={styles.coverage}>{record.coverage}% analysis coverage</span>
          </div>
          <a className={styles.reportAction} href={record.href}>Open exact report <ArrowUpRight size={15} aria-hidden="true" /></a>
        </div>
        <div className={styles.tabs} role="tablist" aria-label="Scan evidence views">
          {views.map(({ label, icon: Icon }, index) => (
            <button key={label} ref={(el) => { tabs.current[index] = el; }} id={tabId(index)}
              type="button" role="tab" aria-selected={view === index} aria-controls={panelId(index)}
              tabIndex={view === index ? 0 : -1} onClick={() => setView(index)} onKeyDown={(event) => navigateTabs(event, index)}>
              <Icon size={15} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <div className={styles.panel} id={panelId(0)} role="tabpanel" aria-labelledby={tabId(0)} hidden={view !== 0} tabIndex={0}>
          <strong>Why this result</strong>
          <p>{record.reason || "This summary has no published decision explanation. Read the exact report for available evidence."}</p>
          {featured.length > 0 && <ul className={styles.capabilities} aria-label="Selected recorded capabilities">
            {featured.map((label) => <li key={label}>{label}</li>)}
          </ul>}
          <details className={styles.artifact}>
            <summary>Artifact details</summary>
            <span>Package SHA-256</span>
            <code>{record.artifactHash}</code>
          </details>
        </div>
        <div className={styles.panel} id={panelId(1)} role="tabpanel" aria-labelledby={tabId(1)} hidden={view !== 1} tabIndex={0}>
          {recorded.length ? <>
            <strong>{recorded.length} capability families recorded</strong>
            <ul className={styles.capabilities}>{recorded.map((label) => <li key={label}>{label}</li>)}</ul>
            <p>Recorded in this package analysis. This list does not identify which checks observed each capability.</p>
          </> : <p>No capability families are listed in this published summary.</p>}
          <p>{record.completedSandbox ? "A completed sandbox run is recorded for this scan." : "No completed sandbox run is reported in this summary."}</p>
        </div>
      </> : <div className={styles.panel}>
        <h2>No published scan available here.</h2>
        <p>Find an extension to check which versions have a public report.</p>
        <a className={styles.reportAction} href="/registry">Browse the registry <ArrowUpRight size={15} aria-hidden="true" /></a>
      </div>}
    </aside>
  );
}

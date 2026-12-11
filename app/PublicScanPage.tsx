import Link from "next/link";
import { ArrowRight, PackageCheck, ScanSearch, ShieldCheck } from "lucide-react";
import ExtensionSearch from "@/app/ExtensionSearch";
import InventoryClient from "@/app/InventoryClient";
import { getPublicAnalysisHistory, getPublicInventory } from "@/lib/productData";
import { getPublicMetrics } from "@/lib/publicMetrics";
import { deriveTrustTier } from "@/lib/trustTiers";
import styles from "@/app/registry/registry.module.css";

const popular = ["GitHub Copilot", "Cline", "Continue", "ESLint", "Docker"];

const HISTORY_PAGE_SIZE = 24;
const INVENTORY_PAGE_SIZE = 240;
const outcomes = new Set(["all", "allow", "review", "block", "incomplete"]);
const severities = new Set(["all", "critical", "high", "medium", "low", "info"]);
const sorts = new Set(["recent", "severity", "name"]);

export default async function ExtensionRegistryPage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; page?: string; retry?: string; filter?: string; outcome?: string; severity?: string; sort?: string }> }) {
  const { q, view, page: rawPage, retry, filter, outcome: rawOutcome, severity: rawSeverity, sort: rawSort } = await searchParams;
  const historyView = view === "history";
  const page = Math.max(1, Number.parseInt(rawPage || "1", 10) || 1);
  const initialQuery = String(filter || "").trim();
  const initialOutcome = outcomes.has(rawOutcome || "") ? rawOutcome as "all" | "allow" | "review" | "block" | "incomplete" : "all";
  const initialSeverity = severities.has(rawSeverity || "") ? rawSeverity as "all" | "critical" | "high" | "medium" | "low" | "info" : "all";
  const initialSort = sorts.has(rawSort || "") ? rawSort as "recent" | "severity" | "name" : "recent";
  const inventory = await getPublicInventory(INVENTORY_PAGE_SIZE, historyView ? 0 : (page - 1) * INVENTORY_PAGE_SIZE, retry === "1");
  const unavailable = inventory.availability === "unavailable";
  const retryParams = new URLSearchParams({ retry: "1", ...(q ? { q } : {}), ...(view ? { view } : {}), ...(rawPage ? { page: rawPage } : {}) });
  const metrics = await getPublicMetrics();
  const history = historyView ? await getPublicAnalysisHistory(HISTORY_PAGE_SIZE, (page - 1) * HISTORY_PAGE_SIZE) : null;
  const reportInventory = history ? { ...inventory, items: history.items } : inventory;
  const reviewCount = inventory.totals.review + inventory.totals.blocked;
  const spotlight = inventory.items.find((item) => item.decision === "review" || item.decision === "block") || inventory.items[0];
  const freshness = freshnessState(inventory.totals.lastScannedAt);
  const pageParams = new URLSearchParams();
  if (q) pageParams.set("q", q);
  if (view) pageParams.set("view", view);
  if (initialQuery) pageParams.set("filter", initialQuery);
  if (initialOutcome !== "all") pageParams.set("outcome", initialOutcome);
  if (initialSeverity !== "all") pageParams.set("severity", initialSeverity);
  if (initialSort !== "recent") pageParams.set("sort", initialSort);
  const pageHref = (nextPage: number) => {
    const params = new URLSearchParams(pageParams);
    if (nextPage > 1) params.set("page", String(nextPage)); else params.delete("page");
    return `/registry${params.toString() ? `?${params.toString()}` : ""}`;
  };
  return <main className={styles.page}>
    <section className={styles.hero}>
      <div className={styles.heroCopy}><span className={styles.eyebrow}><i/> Extension intelligence</span><h1>Know what runs{" "}<br/>in your editor.</h1><p>Search any VS Code or Open VSX extension. Search by name or ID, confirm you found the right one, and read what each release can access before installing.</p></div>
      <div className={styles.searchPanel}><div className={styles.searchHeading}><span><ScanSearch/> Search the registry</span><small>Marketplace + Open VSX</small></div><div className={styles.discoverySearch}><ExtensionSearch initialQuery={q || ""} submitLabel="Find extension"/></div><div className={styles.popular}><span>Popular</span>{popular.map((name) => <Link key={name} href={`/registry?q=${encodeURIComponent(name)}`}>{name}</Link>)}</div><footer><ShieldCheck/><span>Results separate exact matches from similar names.</span></footer></div>
    </section>

    {unavailable ? <section className={styles.unavailable} role="status"><h2>Registry temporarily unavailable</h2><p>We could not load public reports. This does not mean there are no reports or that an extension is safe.</p>{inventory.lastSuccessfulRefresh ? <p>Last known completed analysis: <time dateTime={inventory.lastSuccessfulRefresh}>{new Date(inventory.lastSuccessfulRefresh).toUTCString()}</time></p> : null}<a href={`/registry?${retryParams}`}>Retry loading reports <ArrowRight /></a><Link href="/status">View service status</Link></section> : <section className={styles.snapshot} aria-label="Registry snapshot">
      <div><span>Public intelligence</span><strong>{inventory.totals.extensions.toLocaleString()}</strong><small>current public reports</small></div>
      <div><span>Exact artifacts</span><strong>{(metrics.exact_releases_analyzed ?? inventory.totals.releases).toLocaleString()}</strong><small>releases analyzed across history</small></div>
      <div><span>Needs attention</span><strong>{reviewCount.toLocaleString()}</strong><small>current public outcomes</small></div>
      <div><span>Last public refresh</span><strong className={freshness.stale ? styles.staleValue : styles.freshValue}>{freshness.label}</strong><small>{freshness.stale ? <>Older than 24 hours · <Link href="/status">view service status</Link></> : "latest completed public analysis"}</small></div>
    </section>

    }

    {spotlight && !q && page === 1 ? <section className={styles.signalRoom}>
      <div className={styles.signalIntro}><span className={styles.eyebrow}><i/> Latest finding</span><h2>A recent result worth knowing about.</h2><p>One recent analysis that needs a human decision, refreshed as new releases ship.</p><Link href={`/extensions/${encodeURIComponent(spotlight.extension_id)}`}>Open the full report <ArrowRight/></Link></div>
      <article className={styles.signalCard}><header><div><span>Current public signal</span><strong>{spotlight.display_name}</strong><code>{spotlight.extension_id}@{spotlight.version}</code></div><em className={styles[`signal${signalTone(spotlight.decision)}`]}>{deriveTrustTier(spotlight).label}</em></header><div className={styles.signalEvidence}><div><small>Why it is flagged</small><strong>{spotlight.decision_reason}</strong></div><div><span><b>{spotlight.coverage_percent}%</b> evidence coverage</span><span><b>{spotlight.severity}</b> highest severity</span><span><b>{spotlight.artifact_sha256.slice(0,12)}</b> artifact identity</span></div></div><footer><ShieldCheck/><span>Applies only to this exact release</span><Link href={`/extensions/${encodeURIComponent(spotlight.extension_id)}`}>Open report <ArrowRight/></Link></footer></article>
    </section>:null}

    <section className={styles.catalog}>
      <header className={styles.catalogHeader}><div><span className={styles.eyebrow}><i/> {historyView ? "Published report history" : "Current public set"}</span><h2>{historyView ? <>Published<br/>releases.</> : <>Recently analyzed<br/>extensions.</>}</h2></div><p>{historyView ? "Browse reports for specific extension versions. Each report records the analyzed package and the scanner that produced its findings." : "Every report covers one exact release. Open a report to see the package identity, findings, and analysis coverage."}</p></header>
      <nav className={styles.viewTabs} aria-label="Registry report view"><Link className={!historyView ? styles.viewTabActive : ""} href="/registry">Current public reports {!unavailable ? <strong>{inventory.totals.releases.toLocaleString()}</strong> : null}</Link><Link className={historyView ? styles.viewTabActive : ""} href="/registry?view=history">Published report history <strong>{history?.total.toLocaleString() || "Browse"}</strong></Link></nav>
      {!unavailable ? <InventoryClient inventory={reportInventory} totalCount={history?.total ?? inventory.totals.releases} resultDescription={historyView ? "Published results are pinned to their exact artifact." : "Latest completed report for each analyzed package"} initialQuery={initialQuery} initialOutcome={initialOutcome} initialSeverity={initialSeverity} initialSort={initialSort}/> : null}
      {!unavailable && history && history.total > HISTORY_PAGE_SIZE ? <nav className={styles.pageNav} aria-label="Published report pages"><span>Page {page} of {Math.ceil(history.total / HISTORY_PAGE_SIZE)}</span>{page > 1 ? <Link href={`/registry?view=history&page=${page - 1}`}>Previous</Link> : null}{page * HISTORY_PAGE_SIZE < history.total ? <Link href={`/registry?view=history&page=${page + 1}`}>Next</Link> : null}</nav> : null}
      {!unavailable && !historyView && inventory.totals.releases > INVENTORY_PAGE_SIZE ? <nav className={styles.pageNav} aria-label="Current public report pages"><span>Page {page} of {Math.ceil(inventory.totals.releases / INVENTORY_PAGE_SIZE)}</span>{page > 1 ? <Link href={pageHref(page - 1)}>Previous</Link> : null}{page * INVENTORY_PAGE_SIZE < inventory.totals.releases ? <Link href={pageHref(page + 1)}>Next</Link> : null}</nav> : null}
    </section>

    <section className={styles.trustStrip}><PackageCheck/><div><span>Version-specific</span><strong>A decision never silently follows an extension update.</strong><p>“Analyzed” describes only the analyzed artifact and available evidence. It is not a guarantee of safety.</p></div><Link href="/research">How analysis works <ArrowRight/></Link></section>
  </main>;
}

function signalTone(decision: string) { return decision === "allow" ? "Allow" : decision === "block" ? "Block" : "Review"; }

function relativeTime(value: string | null) {
  if (!value) return "Awaiting data";
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function freshnessState(value: string | null) {
  const label = relativeTime(value);
  if (!value) return { label, stale: true };
  const stale = Date.now() - new Date(value).getTime() > 24 * 60 * 60 * 1000;
  return { label: stale ? `Stale · ${label}` : label, stale };
}

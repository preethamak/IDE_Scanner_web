import Link from "next/link";
import { ArrowUpRight, FileSearch, GitCompareArrows, ShieldCheck } from "lucide-react";
import ExtensionIcon from "@/app/ExtensionIcon";
import ExtensionSearch from "@/app/ExtensionSearch";
import { getPublicInventory, type PublicInventoryItem } from "@/lib/productData";
import { decisionLabel } from "@/lib/dossierPresentation";
import styles from "./authorityLanding.module.css";
import ExtensionSignalBoard from "./ExtensionSignalBoard";
import IdeCompatibility from "./IdeCompatibility";
import ReleaseReviewFilm from "./ReleaseReviewFilm";
import TrustProof from "./TrustProof";

// A preview must link to a completed scan of the exact displayed package.
export function selectPublicReview(items: PublicInventoryItem[]) {
  const complete = items.filter((item) => item.scan_id && item.extension_id &&
    item.version.trim() && !["latest", "unknown"].includes(item.version.trim().toLowerCase()) &&
    /^[a-f0-9]{64}$/i.test(item.artifact_sha256) && ["allow", "review", "block"].includes(item.decision) &&
    Number.isFinite(item.coverage_percent) && item.coverage_percent >= 0 && item.coverage_percent <= 100);

  return complete.find((item) => item.decision === "review" && item.decision_reason?.trim()) ||
    complete.find((item) => item.decision === "review") ||
    complete.find((item) => item.extension_id === "dbaeumer.vscode-eslint") ||
    complete[0] || null;
}

export function publicReviewHref(item: PublicInventoryItem) {
  return `/extensions/${encodeURIComponent(item.extension_id)}/versions/${encodeURIComponent(item.version)}/scans/${encodeURIComponent(item.scan_id)}`;
}

export default async function AuthorityLanding() {
  const inventory = await getPublicInventory(8);
  const review = selectPublicReview(inventory.items);
  const reviewHref = review ? publicReviewHref(review) : "/registry";

  return (
    <main className={styles.page}>
      <section className={styles.hero} aria-labelledby="landing-heading">
        <div className={styles.heroLayout}>
          <div className={styles.heroCopy}>
            <span className={styles.heroKicker}>GuardRails by Abscissa</span>
            <h1 id="landing-heading">Review VS Code extensions <em>before they run.</em></h1>
            <p className={styles.heroLead}>
              See what a release can access. Compare it with the version you approved.
            </p>
            <div className={styles.heroSearch}>
              <ExtensionSearch submitLabel="Find extension" placeholder="Extension name or Marketplace URL" />
              <div className={styles.searchExamples} aria-label="Example extension searches">
                <span>Try</span>
                {["GitHub Copilot", "Cline", "ESLint"].map((name) => (
                  <Link key={name} href={`/registry?q=${encodeURIComponent(name)}`}>{name}</Link>
                ))}
              </div>
            </div>
            <div className={styles.heroLinks}>
              <Link className={styles.heroTextLink} href="/compare">Compare releases</Link>
              <Link className={styles.heroTextLink} href="#how">Team workflow</Link>
            </div>
          </div>
          <aside className={styles.reportExample} aria-label="Public extension report">
            <div className={styles.reportTop}>
              <FileSearch size={17} aria-hidden="true" />
              Public scan evidence
              {review && <span>v{review.version}</span>}
            </div>
            {review ? <>
              <div className={styles.artifact} aria-hidden="true">
                <svg viewBox="0 0 430 86" fill="none" aria-hidden="true">
                  <path d="M0 40H108l38-19h68m-214 35h112l37-19h60M430 32H318l-39 20h-66m217-4H323l-39 20h-62" stroke="currentColor" opacity=".28"/>
                  {[0, 1, 2].map((layer) => (
                    <g key={layer} transform={`translate(215 ${59 - 16 * layer})`}>
                      <path d="M-56 0 0-24 56 0 0 24Z" stroke="currentColor" fill={layer === 2 ? "#a2f5d6" : "#143c3b"} />
                      <path d="M-28-12 28 12M-28 12 28-12" stroke="#15846e" />
                    </g>
                  ))}
                  <path d="M0 40h108l38-19h26M430 48H323l-39 20h-31" stroke="currentColor" strokeDasharray="3 8" />
                </svg>
              </div>
              <div className={styles.reportIdentity}>
                <ExtensionIcon iconUrl={review.icon_url} publisher={review.publisher} name={review.display_name} />
                <div>
                  <h2>{review.display_name}</h2>
                  <code>{review.extension_id}@{review.version}</code>
                </div>
              </div>
              <div className={styles.reportFinding}>
                <strong className={styles.outcome} data-decision={review.decision}>
                  {review.decision === "review" ? "Needs review" : decisionLabel(review.decision)}
                </strong>
                <p>{review.decision_reason?.trim() || "Open this release’s report to see the evidence behind the result."}</p>
              </div>
              <div className={styles.reportMeta}>
                <span>Analysis coverage <strong>{review.coverage_percent}%</strong></span>
                <meter min="0" max="100" value={review.coverage_percent} aria-label="Analysis coverage" />
                <details>
                  <summary>Artifact details</summary>
                  <p>Package SHA-256</p>
                  <code>{review.artifact_sha256}</code>
                </details>
              </div>
              <div className={styles.reportAction}>
                <Link href={reviewHref}>Read the release report <ArrowUpRight size={16} aria-hidden="true" /></Link>
                <svg className={styles.print} viewBox="0 0 128 24" aria-hidden="true">
                  {Array.from(review.artifact_sha256, (digit, i) => (
                    <rect key={i} x={2 * i} y={15 - parseInt(digit, 16)} width="1" height={9 + parseInt(digit, 16)} />
                  ))}
                </svg>
              </div>
            </> : <>
              <div className={styles.reportFinding}>
                <h2>Check the version you’re installing.</h2>
                <p>Search the registry to find available reports and scan status for a specific release.</p>
              </div>
              <div className={styles.reportAction}><Link href="/registry">Browse the registry</Link></div>
            </>}
          </aside>
        </div>
      </section>

      <TrustProof />

      <section className={styles.liveEvidence} aria-labelledby="live-evidence-heading">
        <header className={styles.sectionHeader}>
          <div>
            <span className={styles.sectionKicker}>Public registry</span>
            <h2 id="live-evidence-heading">Public release reports.</h2>
          </div>
          <div>
            <div className={styles.links}>
              <Link href="/registry">Browse the extension registry</Link>
              <Link href="/vscode-extension-security">How the extension scanner works</Link>
            </div>
          </div>
        </header>
        <div className={styles.liveBoard}>
          <ExtensionSignalBoard items={inventory.items} total={inventory.totals.releases} />
        </div>
      </section>

      <section className={styles.demoSection} id="how" aria-labelledby="demo-heading">
        <div className={styles.demoIntro}>
          <span className={styles.sectionKicker}>Team workspace</span>
          <h2 id="demo-heading">What changed since approval?</h2>
          <p>Assign a reviewer and save the reason for each decision.</p>
          <div className={styles.links}>
            <Link href="/workspace">Open the team workspace</Link>
            <Link href="/demos">Watch the product demo</Link>
          </div>
        </div>
        <ReleaseReviewFilm />
      </section>

      <section className={styles.positioning} aria-labelledby="positioning-heading">
        <header className={styles.sectionHeader}>
          <div><h2 id="positioning-heading">Tools for your team.</h2></div>

        </header>
        <div className={styles.positioningGrid}>
          <article>
            <FileSearch aria-hidden="true" />
            <h3>Check what it can access</h3>
            <Link href={reviewHref}>{review ? "Open a public report" : "Find a public report"}</Link>
          </article>
          <article>
            <ShieldCheck aria-hidden="true" />
            <h3>Save the team’s decision</h3>
            <Link href="/workspace">Open the team workspace</Link>
          </article>
          <article>
            <GitCompareArrows aria-hidden="true" />
            <h3>Review the next update</h3>
            <Link href="/monitor">Explore release monitoring</Link>
          </article>
        </div>
        <div className={styles.positioningRead}>
          <strong>What the scan covers</strong>
          <Link href="/research">Inspect the methodology</Link>
        </div>
        <nav className={styles.integrationLinks} aria-label="Connect extension reports to your tools">
          <Link href="/cli">GuardRails CLI</Link>
          <Link href="/badge">Reports, exports, and badges</Link>
          <Link href="/docs/mcp">MCP and API access</Link>
        </nav>
      </section>

      <section className={styles.researchLink} aria-labelledby="research-heading">
        <div>
          <span className={styles.sectionKicker}>Case study</span>
          <h2 id="research-heading">Inside the Solidity Pro investigation.</h2>
        </div>
        <Link href="/research/solidity-pro">Read the case study</Link>
      </section>

      <IdeCompatibility />
    </main>
  );
}

import { decisionLabel } from "@/lib/dossierPresentation";
import type { PublicInventoryItem } from "@/lib/productData";
import { exactReleaseReportHref } from "@/lib/releaseReviewIntent";

export function selectPublishedSpotlight(items: PublicInventoryItem[]) {
  const complete = items.filter((item) => (
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(item.extension_id) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.scan_id) &&
    Boolean(item.version.trim()) && !/^(?:latest|unknown)$/i.test(item.version.trim()) &&
    /^[a-f0-9]{64}$/i.test(item.artifact_sha256) &&
    ["allow", "review", "block"].includes(item.decision) &&
    item.public_outcome !== "incomplete" &&
    Number.isFinite(item.coverage_percent) && item.coverage_percent >= 0 && item.coverage_percent <= 100
  ));
  const item = complete.find(({ decision }) => decision === "review" || decision === "block") || complete[0];
  if (!item) return null;
  return {
    item,
    href: exactReleaseReportHref({ extensionId: item.extension_id, version: item.version, scanId: item.scan_id }),
    needsReview: item.decision !== "allow",
    label: item.decision === "review" ? "Review required" : decisionLabel(item.decision),
    tone: item.decision === "allow" ? "Allow" : item.decision === "block" ? "Block" : "Review",
  };
}

export function publishedAnalysisAge(value: string | null, now = Date.now()) {
  const timestamp = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp)) return { label: "Awaiting data", recent: false };
  const elapsed = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsed / 60_000);
  const hours = Math.floor(minutes / 60);
  const label = minutes < 1 ? "Just now" : minutes < 60 ? `${minutes}m ago` : hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
  const recent = elapsed <= 24 * 60 * 60_000;
  return { label: recent ? label : `Stale · ${label}`, recent };
}

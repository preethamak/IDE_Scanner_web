export type ExtensionPageScan = Record<string, unknown> | null | undefined;

export type ExtensionPageModel = {
  extensionId: string;
  version: string;
  hasPublicReport: boolean;
  evidenceRecordedAt: string | null;
  reportHref: string;
  fullAnalysisHref: string;
  decision: "allow" | "review" | "block" | "incomplete" | "not-scanned";
};

export function extensionPageModel(extensionId: string, version: string, scan: ExtensionPageScan): ExtensionPageModel {
  const id = encodeURIComponent(extensionId);
  const release = encodeURIComponent(version);
  const scanId = scan?.id ? String(scan.id) : "";
  const fullAnalysisHref = scanId ? `/extensions/${id}/versions/${release}/scans/${encodeURIComponent(scanId)}` : `/extensions/${id}/versions/${release}`;
  return {
    extensionId,
    version,
    hasPublicReport: Boolean(scanId),
    evidenceRecordedAt: scanId ? recordedAt(scan?.scanned_at) : null,
    reportHref: `/extensions/${id}/versions/${release}`,
    fullAnalysisHref,
    decision: scanDecision(scan?.decision),
  };
}

export function scanDecision(value: unknown): ExtensionPageModel["decision"] {
  const decision = String(value || "").toLowerCase();
  return decision === "allow" || decision === "review" || decision === "block" || decision === "incomplete" ? decision : "not-scanned";
}

// Only show an explicit timestamp supplied by the published scan, never a
// catalog update, report retrieval time, or inferred freshness estimate.
function recordedAt(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

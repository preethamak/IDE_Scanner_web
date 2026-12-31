import { privateDb } from "@/lib/cloudflarePrivate";
import { readGenerationReportJson } from "@/lib/cloudflareGenerationReportReader";
import type { ExtensionPolicyDecisionRow } from "@/lib/extensionPolicy";

export async function cloudflareExtensionPolicyDecisions(workspaceDecisions: Array<Record<string, unknown>>): Promise<ExtensionPolicyDecisionRow[]> {
  const scanIds = [...new Set(workspaceDecisions.map((decision) => String(decision.scan_id || "")).filter(Boolean))];
  const reports = new Map<string, Record<string, unknown>>();
  // D1 has a bound-parameter limit, so keep each lookup small and avoid an
  // N+1 query storm when a team has a long decision history.
  for (let index = 0; index < scanIds.length; index += 50) {
    const chunk = scanIds.slice(index, index + 50);
    const placeholders = chunk.map(() => "?").join(",");
    const result = await privateDb().prepare(
      `SELECT scan_id,extension_id,version,artifact_sha256,report_json,created_at
       FROM app_scan_reports WHERE scan_id IN (${placeholders})`,
    ).bind(...chunk).all<Record<string, unknown>>();
    for (const report of result.results || []) {
      const scanId = String(report.scan_id || "");
      if (scanId) reports.set(scanId, report);
    }
  }
  const decisions: ExtensionPolicyDecisionRow[] = [];
  for (const decision of workspaceDecisions) {
    const report = reports.get(String(decision.scan_id || "")) || null;
    const extensionId = String(decision.extension_id || "");
    const version = String(decision.version || "");
    const exactReport = report && sameRelease(report, extensionId, version) ? report : null;
    decisions.push({
      ...decision,
      ...(exactReport || {}),
      artifact_identity_match: Boolean(exactReport),
      ...(await cloudflareReportFields(exactReport, extensionId, version)),
    } as ExtensionPolicyDecisionRow);
  }
  return decisions;
}

function sameRelease(row: Record<string, unknown>, extensionId: string, version: string): boolean {
  return String(row.extension_id || "").toLowerCase() === extensionId.toLowerCase()
    && String(row.version || "") === version;
}

async function cloudflareReportFields(
  row: Record<string, unknown> | null,
  extensionId: string,
  version: string,
): Promise<Record<string, unknown>> {
  if (!row?.report_json || !row.scan_id) return {};
  const reportJson = await readGenerationReportJson(String(row.scan_id), String(row.report_json), privateDb());
  if (!reportJson) return {};
  let bundle: Record<string, unknown>;
  try {
    const parsed = JSON.parse(reportJson);
    bundle = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
  const metadata = objectValue(bundle.metadata);
  const extensions = bundle.extensions;
  const candidates = Array.isArray(extensions)
    ? extensions
    : extensions && typeof extensions === "object"
      ? Object.values(extensions)
      : [];
  const detail = candidates.find((item) => item && typeof item === "object" && !Array.isArray(item)
    && sameRelease(item as Record<string, unknown>, extensionId, version)) as Record<string, unknown> | undefined;
  if (!detail) return {};
  const coverage = objectValue(detail.analysis_coverage);
  return {
    scanner_build: String(metadata.scanner_build || detail.scanner_build || "unknown"),
    policy_version: String(metadata.policy_version || detail.policy_version || "unknown"),
    score_schema_version: String(detail.score_schema_version || metadata.score_schema_version || "unknown"),
    // Only used internally to detect known same-version identity conflicts in
    // the policy builder; never export a raw report or identity object.
    artifact_identity: detail.artifact_identity,
    registry: detail.registry,
    target_platform: detail.target_platform,
    analysis_status: String(detail.analysis_status || "unknown"),
    coverage_percent: numberValue(coverage.coverage_percent),
    risk_score: numberValue(detail.risk_score),
    malware_score: numberValue(detail.malware_score),
    trust_tier: String(detail.trust_tier || ""),
    public_outcome: String(detail.public_outcome || ""),
    capabilities: detail.capabilities,
    capability_assessment: detail.capability_assessment,
    relationship_inventory: objectValue(detail.artifact_inventory).extension_relationship_inventory,
  };
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numberValue(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

import { baselineEligible, monitoringRegistry, monitoringStates } from "./teamMonitoring";
import { isConcreteVersion } from "./marketplaceVersion";

type DiscoverySelection = { extension_id: string; version: string; registry?: string };
type WatchPayload = {
  extension_id: string;
  version: string;
  registry: "vs-marketplace";
  baseline_scan_id?: string;
};
type WatchSelection = { payload: WatchPayload; baseline_artifact_sha256?: string };
export type WatchReceipt = "established" | "pending" | "existing" | "unverified";

const extensionIdPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const scanIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digestPattern = /^[0-9a-f]{64}$/i;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function sameId(value: unknown, expected: string) {
  return typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
}

/** The current workspace selector supports Marketplace watches. Do not infer
 * a provider from a bare extension ID or activate a new Open VSX write path. */
export function prepareWorkspaceWatch(selected: DiscoverySelection, product?: unknown): WatchSelection {
  const { extension_id, version, registry } = selected;
  if (registry !== "vs-marketplace" || typeof extension_id !== "string" || !extensionIdPattern.test(extension_id)
    || typeof version !== "string" || !isConcreteVersion(version)) {
    throw new Error("Choose a concrete VS Marketplace release before starting monitoring.");
  }

  const payload: WatchPayload = { extension_id, version, registry };
  const summary = record(product);
  const extension = record(summary?.extension);
  const scan = record(summary?.scan);
  const identity = record(scan?.artifact_identity);
  const coverage = record(scan?.analysis_coverage);
  const signature = record(identity?.signature);
  const integrity = record(signature?.package_integrity);
  // The public summary endpoint resolves an unqualified ID and may return
  // the latest scanned release. Only attach evidence when its independent
  // identity and assessment exactly match what the user selected.
  if (!extension || !scan || !identity || !coverage
    || !sameId(extension.id, extension_id)
    || monitoringRegistry(extension.registry) !== registry
    || !sameId(scan.extension_id, extension_id)
    || scan.version !== version
    || monitoringRegistry(identity.registry) !== registry
    // Older summaries may infer a registry from an inventory row. That is
    // not direct registry acquisition evidence. Native scanner reports attest
    // original_registry_artifact; verified is an optional contradiction flag.
    || identity.original_registry_artifact !== true
    || identity.verified === false
    || signature?.metadata_matches_artifact === false || integrity?.matched === false
    || !sameId(identity.extension_id, extension_id)
    || identity.version !== version
    || identity.sha256 !== scan.artifact_sha256
    || (typeof scan.id !== "string" || !scanIdPattern.test(scan.id))
    || !baselineEligible(scan) || scan.coverage_percent !== 100
    || scan.decision === "incomplete" || scan.public_outcome === "incomplete"
    || coverage.discovered_files === 0
    || (coverage.status != null && coverage.status !== "complete")
    || !["coverage_percent", "executable_file_coverage_percent"].every(key => coverage[key] == null || coverage[key] === 100)
    || coverage.required_providers_complete !== true
    || scan.report_notice_availability !== "available"
    || scan.assessment_current !== true) {
    return { payload };
  }

  return {
    payload: { ...payload, baseline_scan_id: scan.id },
    baseline_artifact_sha256: String(scan.artifact_sha256),
  };
}

function hasBaselineState(value: unknown) {
  return monitoringStates.some(state => state !== "baseline_pending" && value === state) || value === "comparison_ready";
}

/** An OK HTTP response does not by itself prove the selected watch or that an
 * analysis baseline was established. Never infer receipt fields from input. */
export function workspaceWatchReceipt(value: unknown, selection: WatchSelection): WatchReceipt {
  const result = record(value);
  const { payload } = selection;
  if (!result || !sameId(result.extension_id, payload.extension_id)
    || monitoringRegistry(result.registry) !== payload.registry) return "unverified";

  if (payload.baseline_scan_id) {
    return result.baseline_scan_id === payload.baseline_scan_id
      && result.baseline_version === payload.version
      && result.baseline_artifact_sha256 === selection.baseline_artifact_sha256
      && hasBaselineState(result.monitoring_state) ? "established" : "unverified";
  }

  if (result.monitoring_state === "baseline_pending"
    && result.requested_baseline_version === payload.version
    && result.baseline_version == null && result.baseline_scan_id == null && result.baseline_artifact_sha256 == null) return "pending";

  if (result.baseline_version === payload.version
    && typeof result.baseline_scan_id === "string" && scanIdPattern.test(result.baseline_scan_id)
    && typeof result.baseline_artifact_sha256 === "string" && digestPattern.test(result.baseline_artifact_sha256)
    && hasBaselineState(result.monitoring_state)) return "existing";

  return "unverified";
}

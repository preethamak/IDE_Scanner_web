import "server-only";

import { formatGateResult, lookupGateVerdict } from "@/lib/gateLookup";
import { comparisonArtifact, comparisonAvailability, summarizeAssessment, type ScanEvidence } from "@/lib/extensionComparison";
import { reportVerdict } from "@/lib/reportVerdict";

/** A positive comparison recommendation needs both historical detailed evidence
 * and the current location's attested gate for the same immutable candidate.
 * At most one active-gate lookup is performed, only for an otherwise eligible pair. */
export async function verifyComparisonCandidate(extension: string, version: string, left: ScanEvidence, right: ScanEvidence): Promise<"allow" | "block" | null> {
  if (!comparisonAvailability(left, right).comparable || !right.scan ||
      summarizeAssessment(left.scan).assessment_state !== "notice_clear" ||
      summarizeAssessment(right.scan).assessment_state !== "notice_clear") return null;
  const candidate = right.scan;
  const identity = comparisonArtifact(candidate);
  const evaluated = reportVerdict(candidate, extension, version, identity.registry, right.files.length);
  if (evaluated.decision !== candidate.decision || (evaluated.decision !== "allow" && evaluated.decision !== "block")) return null;
  const check = { extension, version };
  const detailedGate = formatGateResult(check, candidate, false);
  if (detailedGate.decision !== evaluated.decision || (evaluated.decision === "allow" && detailedGate.verdict !== "pass")) return null;

  try {
    const active = await lookupGateVerdict(check, false);
    if (active.scan_id !== candidate.id || active.checked.artifact_sha256 !== candidate.artifact_sha256 ||
        String(active.checked.extension_id || "").toLowerCase() !== extension.toLowerCase() ||
        active.checked.version !== version || active.checked.registry !== identity.registry ||
        active.checked.target_platform !== identity.target_platform || active.decision !== evaluated.decision) return null;
    if (active.verdict === "pass" && evaluated.decision === "allow") return "allow";
    if (active.verdict === "fail" && evaluated.decision === "block") return "block";
  } catch {
    // Unavailable active attestation remains history-only, not an approval.
  }
  return null;
}

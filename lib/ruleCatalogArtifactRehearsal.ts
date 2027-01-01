/**
 * Offline rule-catalog publication rehearsal. No runtime route imports this
 * module, no database/storage credentials or writes, and no activation.
 * The producer must be called with hydrated, exact rows from the real
 * publication revalidation boundary; synthetic tests are not that proof.
 */
import { createHash } from "node:crypto";
import { assertAccuracyGate } from "../scripts/accuracy-gate.mjs";
import { validatePublicationManifest, MAX_PUBLICATION_REPORTS } from "../scripts/publication-manifest.mjs";
import { cloudflarePublicationMismatches } from "../scripts/cloudflare-publication-revalidation.mjs";
import { singleExtensionDetail } from "../scripts/publication-canonical.mjs";
import { publicationFreshSince } from "../scripts/publication-freshness.mjs";
import { catalogFromCloudflareReleaseMember, type ActiveRuleCatalog, type RuleReference } from "./rules";

type Row = Record<string, unknown>;
export const RULE_CATALOG_ARTIFACT_FORMAT = "abscissa-rule-catalog-v1";
export const MAX_RULE_CATALOG_ARTIFACT_BYTES = 512 * 1024;
const MAX_MANIFEST_BYTES = 24 * 1024 * 1024;
const MAX_GATE_BYTES = 16 * 1024 * 1024;
const BATCH_SIZE = 16;
// Match the existing decoded scan-callback limit; the lower aggregate
// offline bound prevents 16 individually large reports being parsed at once.
export const MAX_HYDRATED_REPORT_BYTES = 50 * 1024 * 1024;
export const MAX_HYDRATED_BATCH_BYTES = 64 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const SCANNER_BUILD = /^[0-9a-f]{40}$/;

type Binding = {
  release_id: string;
  scanner_build: string;
  policy_version: string;
  ruleset_version: string;
  score_schema_version: string;
  member_count: number;
  accuracy_gate_corpus_id: string;
  accuracy_gate_corpus_version: string;
  accuracy_gate_sha256: string;
  validation_manifest_sha256: string;
  manifest_fresh_since: string | null;
  membership_sha256: string;
  hydrated_payloads_sha256: string;
  catalog_sha256: string;
};

/** These are proposed fixture fields only; none exist on the live active row. */
type ProposedPointerFields = Omit<Binding, "release_id" | "member_count"> & {
  id: string;
  expected_reports: number;
  rules_artifact_format: typeof RULE_CATALOG_ARTIFACT_FORMAT;
  rules_artifact_sha256: string;
};

function asRecord(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Row;
}
function canonicalText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value !== value.trim()) throw new Error("Invalid " + label + ".");
  return value;
}
function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function exactSha(value: unknown, label: string): string {
  const digest = canonicalText(value, label);
  if (!SHA256.test(digest)) throw new Error("Invalid " + label + ".");
  return digest;
}
function parseBytes(bytes: Uint8Array, limit: number): Row {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > limit) throw new Error("Missing or oversized publication evidence.");
  return asRecord(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}
function checkedMemberCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_PUBLICATION_REPORTS) {
    throw new Error("Invalid publication member count.");
  }
  return value;
}
function checkRuntimeReceipt(item: Row, bundle: Row): void {
  // The manifest builder projects these fields from the already validated
  // canonical report. Check the supplied receipt against the same evidence;
  // the existing publication revalidator and shared runtime coverage guard
  // are still mandatory. Do not trust a manifest's positive flag by itself.
  const detail = asRecord(singleExtensionDetail(bundle.extensions));
  const metadata = asRecord(bundle.metadata);
  const coverage = asRecord(detail.analysis_coverage);
  const provider = asRecord(asRecord(coverage.providers).dynamic_sandbox);
  const runtime = asRecord(asRecord(metadata.intelligence_snapshot).dynamic_sandbox);
  const supplied = asRecord(item.runtime_contract);
  const expected = {
    profile: "deep",
    analysis_status: "complete",
    coverage_status: "complete",
    required: provider.required,
    provider_status: provider.status,
    execution: provider.execution,
    runtime_policy: provider.policy,
    executed: provider.executed,
    runtime_run_status: String(provider.runtime_run_status || ""),
    external_syscall_trace: provider.external_syscall_trace,
    external_syscall_trace_available: runtime.external_syscall_trace_available,
  };
  if (metadata.profile !== expected.profile || detail.analysis_status !== expected.analysis_status
    || coverage.status !== expected.coverage_status
    || (provider.required !== true && provider.required !== false)
    || provider.execution !== (provider.required ? "controlled-bubblewrap" : "policy-gated")
    || Object.entries(expected).some(([key, value]) => supplied[key] !== value)) {
    throw new Error("Manifest runtime receipt does not match the validated report.");
  }
}

const RULE_FIELDS = [
  "id", "title", "category", "evidence", "severity", "engine", "description",
  "recommendation", "decisionEffect", "confidenceBasis", "falsePositiveNotes",
] as const;
function isExactNormalizedCatalog(value: unknown): value is RuleReference[] {
  if (!Array.isArray(value) || !value.length) return false;
  let previous = "";
  const ids = new Set<string>();
  for (const rule of value) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)
      || Object.keys(rule).join("\u0000") !== RULE_FIELDS.join("\u0000")
      || !RULE_FIELDS.every(field => typeof rule[field] === "string" && rule[field] === rule[field].trim())
      || !rule.id || !rule.title || ids.has(rule.id)
      || (previous && previous.localeCompare(rule.id) > 0)) return false;
    ids.add(rule.id);
    previous = rule.id;
  }
  return true;
}

export function beginRuleCatalogRehearsal(input: {
  releaseId: string;
  manifestBytes: Uint8Array;
  accuracyGateBytes: Uint8Array;
  expectedFreshSince: string | null;
  nowMs: number;
}) {
  const releaseId = canonicalText(input.releaseId, "release ID");
  const manifest = parseBytes(input.manifestBytes, MAX_MANIFEST_BYTES);
  const gate = parseBytes(input.accuracyGateBytes, MAX_GATE_BYTES);
  const manifestHash = sha256(input.manifestBytes);
  const gateHash = sha256(input.accuracyGateBytes);
  const scannerBuild = canonicalText(manifest.scanner_build, "scanner build");
  if (!SCANNER_BUILD.test(scannerBuild)) throw new Error("Invalid scanner build.");
  const expected = {
    scannerBuild,
    policyVersion: canonicalText(manifest.policy_version, "policy version"),
    rulesetVersion: canonicalText(manifest.ruleset_version, "ruleset version"),
    scoreSchemaVersion: canonicalText(manifest.score_schema_version, "score schema"),
  };
  assertAccuracyGate(gate, {
    scanner_build: expected.scannerBuild,
    policy_version: expected.policyVersion,
    ruleset_version: expected.rulesetVersion,
  });
  const gateCorpusId = canonicalText(gate.corpus_id, "gate corpus");
  const gateCorpusVersion = canonicalText(gate.corpus_version, "gate corpus version");
  const manifestGate = asRecord(manifest.accuracy_gate);
  if (manifest.accuracy_gate_sha256 !== gateHash || manifestGate.corpus_id !== gateCorpusId
    || manifestGate.corpus_version !== gateCorpusVersion || manifestGate.scanner_build !== scannerBuild) {
    throw new Error("Manifest is not bound to the supplied accuracy-gate bytes.");
  }
  const nowMs = input.nowMs;
  if (!Number.isSafeInteger(nowMs) || nowMs < 1
    || (input.expectedFreshSince !== null && typeof input.expectedFreshSince !== "string")) {
    throw new Error("Invalid publication cutoff context.");
  }
  const freshSince: string | null = publicationFreshSince(input.expectedFreshSince, nowMs);
  if ((manifest.fresh_since === undefined ? null : manifest.fresh_since) !== freshSince) throw new Error("Manifest freshness cutoff mismatch.");
  if (!Array.isArray(manifest.extensions)) throw new Error("Missing manifest membership.");
  const count = checkedMemberCount(manifest.extensions.length);
  validatePublicationManifest(manifest.extensions);

  const members = new Map<string, Row>();
  for (const raw of manifest.extensions) {
    const member = asRecord(raw);
    const id = canonicalText(member.scan_id, "scan ID");
    canonicalText(member.extension_id, "extension ID");
    canonicalText(member.version, "extension version");
    const artifact = canonicalText(member.artifact_hash, "artifact hash");
    if (!/^[a-f0-9]{64}$/i.test(artifact)
      || !["allow", "review", "block"].includes(canonicalText(member.decision, "decision"))
      || member.policy_version !== expected.policyVersion || member.ruleset_version !== expected.rulesetVersion
      || member.score_schema_version !== expected.scoreSchemaVersion) throw new Error("Manifest release identity mismatch.");
    members.set(id, member);
  }
  if (members.size !== count) throw new Error("Manifest membership is ambiguous.");

  const payloadHashes = new Map<string, string>();
  let catalog: RuleReference[] | null = null;
  let fingerprint = "";
  let failed = false;
  let sealed = false;

  function ensureOpen() {
    if (failed || sealed) throw new Error("Catalog rehearsal is no longer open.");
  }

  function appendHydratedRows(rows: Row[]): void {
    ensureOpen();
    try {
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > BATCH_SIZE) throw new Error("Invalid bounded revalidation batch.");
      const batchIds = new Set<string>();
      let batchBytes = 0;
      const batchMembers = rows.map(row => {
        const id = canonicalText(asRecord(row).scan_id, "row scan ID");
        if (typeof row.report_json !== "string" || !row.report_json) throw new Error("Missing exact hydrated report bytes.");
        const byteLength = Buffer.byteLength(row.report_json, "utf8");
        if (byteLength > MAX_HYDRATED_REPORT_BYTES) throw new Error("Hydrated report exceeds the decoded callback byte bound.");
        batchBytes += byteLength;
        if (batchBytes > MAX_HYDRATED_BATCH_BYTES) throw new Error("Hydrated batch exceeds the aggregate byte bound.");
        const member = members.get(id);
        if (!member || payloadHashes.has(id) || batchIds.has(id)) throw new Error("Unexpected or duplicate revalidated scan.");
        batchIds.add(id);
        return member;
      });
      const mismatches = cloudflarePublicationMismatches({ extensions: batchMembers, rows, scannerBuild });
      if (mismatches.length) throw new Error("Existing publication row revalidation rejected the batch.");
      for (const [index, row] of rows.entries()) {
        const member = batchMembers[index];
        if (typeof row.report_json !== "string" || !row.report_json
          || typeof row.extension_id !== "string" || typeof row.version !== "string" || typeof row.artifact_sha256 !== "string") {
          throw new Error("Missing exact hydrated report bytes or identity.");
        }
        if (freshSince) {
          const createdAt = canonicalText(row.created_at, "report creation timestamp");
          const time = Date.parse(createdAt);
          if (!Number.isFinite(time) || new Date(time).toISOString() !== createdAt
            || time < Date.parse(freshSince) || time > nowMs) throw new Error("Report is outside the publication cutoff.");
        }
        const bundle = asRecord(JSON.parse(row.report_json));
        const metadata = asRecord(bundle.metadata);
        const detail = asRecord(singleExtensionDetail(bundle.extensions));
        if (metadata.policy_version !== expected.policyVersion || metadata.ruleset_version !== expected.rulesetVersion
          || detail.score_schema_version !== expected.scoreSchemaVersion) throw new Error("Hydrated report release identity mismatch.");
        checkRuntimeReceipt(member, bundle);
        const rules = catalogFromCloudflareReleaseMember(bundle, {
          extension_id: member.extension_id, version: member.version, artifact_sha256: member.artifact_hash,
        }, expected);
        if (!rules || !isExactNormalizedCatalog(rules)) throw new Error("Hydrated report has no exact normalized rule catalog.");
        const candidate = JSON.stringify(rules);
        if (fingerprint && candidate !== fingerprint) throw new Error("Revalidated reports do not agree on one rule catalog.");
        fingerprint = candidate;
        catalog = rules;
        payloadHashes.set(String(member.scan_id), sha256(row.report_json));
      }
    } catch (error) {
      // A rejected batch cannot be skipped, repaired in place or sealed.
      failed = true;
      throw error;
    }
  }

  function finish(): { bytes: Uint8Array; proposedPointer: ProposedPointerFields } {
    ensureOpen();
    if (!catalog || payloadHashes.size !== count) {
      failed = true;
      throw new Error("Cannot seal an incomplete rule catalog proof.");
    }
    sealed = true;
    // Commit to exact scan IDs, normalized artifact identity and every
    // exact hydrated JSON byte string. Order is independent of batch arrival
    // and does not require storing report bodies or exposing them in artifact.
    const ids = Array.from(members.keys()).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const membershipHash = sha256(JSON.stringify(ids.map(id => {
      const member = members.get(id)!;
      return [id, String(member.extension_id).toLowerCase(), member.version, String(member.artifact_hash).toLowerCase()];
    })));
    const payloadHash = sha256(JSON.stringify(ids.map(id => [id, payloadHashes.get(id)])));
    const binding: Binding = {
      release_id: releaseId,
      scanner_build: scannerBuild,
      policy_version: expected.policyVersion,
      ruleset_version: expected.rulesetVersion,
      score_schema_version: expected.scoreSchemaVersion,
      member_count: count,
      accuracy_gate_corpus_id: gateCorpusId,
      accuracy_gate_corpus_version: gateCorpusVersion,
      accuracy_gate_sha256: gateHash,
      validation_manifest_sha256: manifestHash,
      manifest_fresh_since: freshSince,
      membership_sha256: membershipHash,
      hydrated_payloads_sha256: payloadHash,
      catalog_sha256: sha256(fingerprint),
    };
    const bytes = Buffer.from(JSON.stringify({ format: RULE_CATALOG_ARTIFACT_FORMAT, binding, rules: catalog }), "utf8");
    if (bytes.byteLength > MAX_RULE_CATALOG_ARTIFACT_BYTES) throw new Error("Rule catalog exceeds the single-artifact bound.");
    const { release_id, member_count, ...provenFields } = binding;
    return {
      bytes,
      // This is NOT an active row. Future activation must persist these
      // exact fields only after durable artifact read-back verification,
      // together with the independently trusted active release identity.
      proposedPointer: { id: release_id, expected_reports: member_count, ...provenFields,
        rules_artifact_format: RULE_CATALOG_ARTIFACT_FORMAT, rules_artifact_sha256: sha256(bytes) },
    };
  }

  return { appendHydratedRows, finish };
}

/**
 * Pure reader rehearsal. The caller must obtain this pointer from the
 * authoritative active release row in a future atomic publication protocol.
 * A digest a user supplies with their own artifact is NOT trusted evidence.
 * Legacy/missing/corrupt pointers return null; no alternate provider lookup.
 */
export function verifyRuleCatalogRehearsal(bytes: Uint8Array, trustedActiveRelease: unknown): ActiveRuleCatalog | null {
  try {
    const active = asRecord(trustedActiveRelease);
    const count = checkedMemberCount(active.expected_reports);
    if (active.active !== 1 || active.report_count_at_activation !== count
      || active.rules_artifact_format !== RULE_CATALOG_ARTIFACT_FORMAT) return null;
    const activatedAt = canonicalText(active.activated_at, "activation timestamp");
    const activatedTime = Date.parse(activatedAt);
    if (!Number.isFinite(activatedTime) || new Date(activatedTime).toISOString() !== activatedAt) return null;
    const expectedArtifactHash = exactSha(active.rules_artifact_sha256, "artifact digest");
    const artifact = parseBytes(bytes, MAX_RULE_CATALOG_ARTIFACT_BYTES);
    if (sha256(bytes) !== expectedArtifactHash || artifact.format !== RULE_CATALOG_ARTIFACT_FORMAT) return null;
    const scannerBuild = canonicalText(active.scanner_build, "scanner build");
    if (!SCANNER_BUILD.test(scannerBuild)) return null;
    const cutoff = active.manifest_fresh_since;
    // This is the original cutoff, not a current freshness assertion.
    if (cutoff !== null && (typeof cutoff !== "string" || !Number.isFinite(Date.parse(cutoff))
      || new Date(Date.parse(cutoff)).toISOString() !== cutoff || Date.parse(cutoff) > activatedTime)) return null;
    const binding: Binding = {
      release_id: canonicalText(active.id, "release ID"),
      scanner_build: scannerBuild,
      policy_version: canonicalText(active.policy_version, "policy version"),
      ruleset_version: canonicalText(active.ruleset_version, "ruleset version"),
      score_schema_version: canonicalText(active.score_schema_version, "score schema"),
      member_count: count,
      accuracy_gate_corpus_id: canonicalText(active.accuracy_gate_corpus_id, "gate corpus"),
      accuracy_gate_corpus_version: canonicalText(active.accuracy_gate_corpus_version, "gate corpus version"),
      accuracy_gate_sha256: exactSha(active.accuracy_gate_sha256, "gate digest"),
      validation_manifest_sha256: exactSha(active.validation_manifest_sha256, "manifest digest"),
      manifest_fresh_since: cutoff,
      membership_sha256: exactSha(active.membership_sha256, "membership digest"),
      hydrated_payloads_sha256: exactSha(active.hydrated_payloads_sha256, "payload digest"),
      catalog_sha256: exactSha(active.catalog_sha256, "catalog digest"),
    };
    const rules = artifact.rules;
    if (!isExactNormalizedCatalog(rules) || sha256(JSON.stringify(rules)) !== binding.catalog_sha256) return null;
    // Exact canonical bytes bind every release field, reject duplicate/extra
    // JSON keys and never normalize untrusted data into different rule text.
    const canonical = Buffer.from(JSON.stringify({ format: RULE_CATALOG_ARTIFACT_FORMAT, binding, rules }), "utf8");
    if (!canonical.equals(Buffer.from(bytes))) return null;
    return {
      policyVersion: binding.policy_version,
      rulesetVersion: binding.ruleset_version,
      scoreSchemaVersion: binding.score_schema_version,
      scannerBuild: binding.scanner_build,
      rules,
    };
  } catch {
    return null;
  }
}

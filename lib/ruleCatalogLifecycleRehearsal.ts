/**
 * Inactive compact catalog lifecycle contract. No live storage adapter, route,
 * mutation, activation, or member immutability claim is implemented here.
 */
import { verifyRuleCatalogRehearsal, MAX_RULE_CATALOG_ARTIFACT_BYTES } from "./ruleCatalogArtifactRehearsal";
import type { ActiveRuleCatalog } from "./rules";

type RecordValue = Record<string, unknown>;
type ActiveSnapshot = {
  revision: number;
  status: "active";
  memberIntegrity: "immutable-and-available";
  activeRelease: RecordValue;
};
type RetirementReason = "correction" | "withdrawal" | "integrity-loss" | "retention" | "generation-transition";
type RetiredSnapshot = {
  revision: number;
  status: "retired";
  retiredReleaseId: string;
  retiredArtifactSha256: string;
  reason: RetirementReason;
  activeRelease: null;
};
type RetirementProposal = {
  expectedRevision: number;
  next: RetiredSnapshot;
  mutationAuthorized: false;
};

const SHA256 = /^[0-9a-f]{64}$/;
const reasons = new Set<RetirementReason>(["correction", "withdrawal", "integrity-loss", "retention", "generation-transition"]);
function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
}
function canonicalId(value: unknown): value is string {
  return typeof value === "string" && !!value && value === value.trim();
}
function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}
function digest(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && SHA256.test(value);
}
function retirementReason(value: unknown): value is RetirementReason {
  return typeof value === "string" && reasons.has(value as RetirementReason);
}
function activeSnapshot(value: unknown): ActiveSnapshot | null {
  const state = record(value);
  if (!state || state.status !== "active" || !revision(state.revision)
    || state.memberIntegrity !== "immutable-and-available") return null;
  const active = record(state.activeRelease);
  if (!active || active.active !== 1 || !canonicalId(active.id) || !digest(active.rules_artifact_sha256)) return null;
  // Capture primitive identity before asynchronous retrieval; never retain a
  // reference to mutable data from the authority adapter.
  return { revision: state.revision, status: "active", memberIntegrity: "immutable-and-available", activeRelease: { ...active } };
}

/**
 * A future adapter must supply authoritative, linearizable reads, a globally
 * monotonic revision (never reset on failover), and a trustworthy member
 * immutability/availability guarantee. A producer's proposed pointer alone
 * is not that authority. This is a rehearsal, not proof of those properties.
 *
 * Read a bounded immutable object strictly by the active digest, validate it,
 * then read current control again. Linearization point is the second control
 * read: a concurrent retirement or changed activation yields unavailable.
 * There is no fallback or cache. An adapter must enforce the bound before
 * buffering; this pure client only rechecks returned bytes.
 */
export async function readCurrentRuleCatalogRehearsal(adapter: {
  readControl: () => Promise<unknown>;
  readArtifact: (sha256: string, maxBytes: number) => Promise<Uint8Array | null>;
}): Promise<ActiveRuleCatalog | null> {
  try {
    const first = activeSnapshot(await adapter.readControl());
    if (!first) return null;
    const artifactSha = first.activeRelease.rules_artifact_sha256 as string;
    const raw = await adapter.readArtifact(artifactSha, MAX_RULE_CATALOG_ARTIFACT_BYTES);
    if (!(raw instanceof Uint8Array) || !raw.byteLength || raw.byteLength > MAX_RULE_CATALOG_ARTIFACT_BYTES) return null;
    const bytes = Uint8Array.from(raw);
    if (!verifyRuleCatalogRehearsal(bytes, first.activeRelease)) return null;
    const last = activeSnapshot(await adapter.readControl());
    if (!last || last.revision !== first.revision
      || last.activeRelease.id !== first.activeRelease.id
      || last.activeRelease.activated_at !== first.activeRelease.activated_at
      || last.activeRelease.rules_artifact_sha256 !== artifactSha) return null;
    // Both snapshots must bind every artifact field through the existing exact
    // verifier, not only ID/revision (a malformed authority fails closed).
    return verifyRuleCatalogRehearsal(bytes, last.activeRelease);
  } catch {
    return null;
  }
}

/**
 * Build an offline CAS proposal: retire the exact active pointer before any
 * member correction, deletion, generation move or integrity withdrawal.
 * Do not use the public reader's availability attestation here; an already
 * damaged release still needs retirement. A malformed or stale pointer is
 * not permission to retire something else. No state is written.
 */
export function proposeRuleCatalogRetirement(current: unknown, requestedTarget: unknown): RetirementProposal | null {
  try {
    const state = record(current);
    const target = record(requestedTarget);
    const active = record(state?.activeRelease);
    if (!target || !state || state.status !== "active" || !revision(state.revision)
      || state.revision >= Number.MAX_SAFE_INTEGER || state.revision !== target.revision
      || !active || active.active !== 1 || !canonicalId(target.releaseId)
      || !digest(target.artifactSha256) || active.id !== target.releaseId
      || active.rules_artifact_sha256 !== target.artifactSha256
      || !retirementReason(target.reason)) return null;
    return {
      expectedRevision: state.revision,
      next: { revision: state.revision + 1, status: "retired", activeRelease: null,
        retiredReleaseId: target.releaseId, retiredArtifactSha256: target.artifactSha256, reason: target.reason },
      mutationAuthorized: false,
    };
  } catch { return null; }
}

/**
 * A matching durable authority readback is necessary before a future writer
 * may touch retired data. Merely obtaining a proposal is insufficient.
 * This conservative fixture requires the exact next revision, not a newer
 * unrelated snapshot; on turnover, abort and reconcile persisted tombstones.
 * No actual writer permission is conferred by this result.
 */
export function matchesRetiredRuleCatalogReadback(value: unknown, authoritative: unknown): boolean {
  try {
    const state = record(authoritative);
    const proposal = record(value);
    const next = record(proposal?.next);
    return !!state && !!proposal && !!next && proposal.mutationAuthorized === false
      && revision(proposal.expectedRevision) && revision(next.revision)
      && next.revision === proposal.expectedRevision + 1
      && next.mutationAuthorized === undefined && state.mutationAuthorized === undefined
      && next.activeRelease === null && next.status === "retired"
      && canonicalId(next.retiredReleaseId) && digest(next.retiredArtifactSha256) && retirementReason(next.reason)
      && state.revision === next.revision && state.status === "retired" && state.activeRelease === null
      && state.retiredReleaseId === next.retiredReleaseId && state.retiredArtifactSha256 === next.retiredArtifactSha256
      && state.reason === next.reason;
  } catch { return false; }
}

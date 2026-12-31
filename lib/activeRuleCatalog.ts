import "server-only";

import { serviceDb } from "@/lib/supabase";
import { cloudflarePrivateAvailable, loadCloudflareReportJson } from "@/lib/cloudflareDeepScan";
import { privateDb, type PrivateDatabase } from "@/lib/cloudflarePrivate";
import { catalogFromReleaseReport, hasCompletePublicCoverage, type ActiveRuleCatalog } from "@/lib/rules";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";

/**
 * Reads the catalog embedded in the active immutable scanner release. The web
 * application never carries a second copy of scanner rules or a ruleset label:
 * publishing a release makes this exact catalog visible to pages and the API.
 */
export async function getActiveRuleCatalog(): Promise<ActiveRuleCatalog | null> {
  try {
    if (cloudflarePrivateAvailable()) {
      const cloudflare = await getCloudflareActiveRuleCatalog();
      // Only a genuinely absent D1 active release can use the existing
      // Supabase fallback. A corrupt/incomplete active D1 cohort cannot
      // substitute another backend's publication.
      if (cloudflare.activeObserved) return cloudflare.catalog;
    }
    const db = serviceDb();
    const release = await db
      .from("scan_publication_releases")
      .select("id,policy_version,ruleset_version,score_schema_version,scanner_build,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256")
      .eq("active", true)
      .limit(1)
      .maybeSingle();
    if (release.error || !release.data?.id) return null;
    if (!hasAccuracyGateAttestation(release.data)) return null;

    const members = await db
      .from("scan_publication_release_scans")
      .select("scan_id")
      .eq("release_id", release.data.id);
    const scanIds = (members.data || []).map((member) => String(member.scan_id || "")).filter(Boolean);
    if (members.error || scanIds.length === 0) return null;

    const scans = await db
      .from("scans")
      .select("id,canonical_report,policy_version,ruleset_version,score_schema_version,scanner_build")
      .in("id", scanIds)
      .eq("analysis_status", "complete")
    if (scans.error || (scans.data || []).length !== scanIds.length) return null;

    const policyVersion = text(release.data.policy_version);
    const rulesetVersion = text(release.data.ruleset_version);
    const scoreSchemaVersion = text(release.data.score_schema_version);
    const scannerBuild = text(release.data.scanner_build);
    if (!policyVersion || !rulesetVersion || !scoreSchemaVersion || !scannerBuild) return null;
    const expected = { policyVersion, rulesetVersion, scoreSchemaVersion, scannerBuild };
    let rules: ActiveRuleCatalog["rules"] | null = null;
    let fingerprint = "";
    for (const scan of scans.data || []) {
      if (
        text(scan.policy_version) !== policyVersion
        || text(scan.ruleset_version) !== rulesetVersion
        || text(scan.score_schema_version) !== scoreSchemaVersion
        || text(scan.scanner_build) !== scannerBuild
      ) return null;
      if (!hasCompletePublicCoverage(scan.canonical_report)) return null;
      const candidate = catalogFromReleaseReport(scan.canonical_report, expected);
      if (!candidate) return null;
      const candidateFingerprint = JSON.stringify(candidate);
      if (fingerprint && fingerprint !== candidateFingerprint) return null;
      rules = candidate;
      fingerprint = candidateFingerprint;
    }
    return rules ? { ...expected, rules } : null;
  } catch {
    return null;
  }
}

// Bound the payload returned by one D1 statement, and the total number of
// rows/pages considered. This is a synchronous reader safety limit, not a
// publication-size target. A large cohort still requires a separate attested
// catalog artifact to avoid revalidating every report per public request.
const RULE_CATALOG_PAGE_SIZE = 16;
const MAX_RULE_CATALOG_MEMBERS = 10_000;
const RELEASE_FIELDS = "id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,activated_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256";
const ACTIVE_RELEASE_SQL = `SELECT ${RELEASE_FIELDS} FROM app_scan_publication_releases WHERE active=1 LIMIT 1`;
type CloudflareCatalog = { activeObserved: false } | { activeObserved: true; catalog: ActiveRuleCatalog | null };
const invalidCloudflareCatalog = (): CloudflareCatalog => ({ activeObserved: true, catalog: null });

async function getCloudflareActiveRuleCatalog(): Promise<CloudflareCatalog> {
  const db = privateDb();
  const release = await db.prepare(ACTIVE_RELEASE_SQL).first<Record<string, unknown>>();
  if (release === null) return { activeObserved: false };
  if (!release || typeof release !== "object" || Array.isArray(release)) return invalidCloudflareCatalog();
  // D1's INTEGER columns return numbers. Do not coerce missing, malformed
  // or unreasonably large cohort sizes into an unbounded read.
  const expectedReports = release.expected_reports;
  if (!text(release.id) || !hasAccuracyGateAttestation(release)
    || typeof expectedReports !== "number" || !Number.isSafeInteger(expectedReports)
    || expectedReports < 1 || expectedReports > MAX_RULE_CATALOG_MEMBERS
    || release.report_count_at_activation !== expectedReports) return invalidCloudflareCatalog();

  const releaseId = String(release.id);
  const expected = {
    policyVersion: text(release.policy_version),
    rulesetVersion: text(release.ruleset_version),
    scoreSchemaVersion: text(release.score_schema_version),
    scannerBuild: text(release.scanner_build),
  };
  if (!expected.policyVersion || !expected.rulesetVersion || !expected.scoreSchemaVersion || !expected.scannerBuild) return invalidCloudflareCatalog();

  // Count only membership index entries, not report payloads. The +1 cap
  // detects an oversized/inconsistent release without traversing a huge
  // corrupted cohort. Unlike the prior wide query, a count mismatch needs
  // no report download or hydration.
  if (!await countMatches(db, releaseId, expectedReports)) return invalidCloudflareCatalog();

  let rules: ActiveRuleCatalog["rules"] | null = null;
  let fingerprint = "";
  const identities = new Set<string>();
  let cursor = "";
  let seen = 0;
  // The publisher creates a fresh immutable ID for each cohort before
  // activation. Keyset traversal stays pinned to that ID, using the
  // (release_id,scan_id) membership primary key, not OFFSET or report age.
  // Join exact report identity before reading its JSON; a missing/mismatched
  // member cannot be silently replaced with another release or private job.
  while (seen < expectedReports) {
    const limit = Math.min(RULE_CATALOG_PAGE_SIZE, expectedReports - seen);
    const page = await db.prepare(`
      SELECT m.scan_id,m.extension_id,m.version,m.artifact_sha256,r.report_json
      FROM app_scan_publication_release_reports m
      JOIN app_scan_reports r ON r.scan_id=m.scan_id
        AND lower(r.extension_id)=lower(m.extension_id)
        AND r.version=m.version AND lower(r.artifact_sha256)=lower(m.artifact_sha256)
      JOIN app_scan_jobs j ON j.id=r.job_id
      JOIN app_scan_publication_releases a ON a.id=m.release_id AND a.active=1
      WHERE m.release_id=? AND m.scan_id>?
        AND j.scan_purpose IN ('public_intelligence','benchmark')
      ORDER BY m.scan_id LIMIT ?
    `).bind(releaseId, cursor, limit).all<Record<string, unknown>>();
    if (page.success !== true || !Array.isArray(page.results) || page.results.length !== limit) return invalidCloudflareCatalog();

    // Validate the whole page before any payload hydration. D1 uses binary
    // ordering for this index; compare UTF-8 bytes rather than locale sort.
    for (const member of page.results) {
      if (!member || typeof member !== "object" || typeof member.scan_id !== "string" || !member.scan_id
        || Buffer.compare(Buffer.from(member.scan_id), Buffer.from(cursor)) <= 0
        || typeof member.extension_id !== "string" || !member.extension_id.trim()
        || typeof member.version !== "string" || !member.version.trim()
        || typeof member.artifact_sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(member.artifact_sha256)
        || typeof member.report_json !== "string" || !member.report_json) return invalidCloudflareCatalog();
      const key = JSON.stringify([member.extension_id.toLowerCase(), member.version]);
      if (identities.has(key)) return invalidCloudflareCatalog();
      identities.add(key);
      cursor = member.scan_id;
    }
    for (const member of page.results) {
      const reportJson = await loadCloudflareReportJson(String(member.scan_id), String(member.report_json), db);
      if (!reportJson) return invalidCloudflareCatalog();
      let bundle: Record<string, unknown>;
      try {
        bundle = JSON.parse(reportJson) as Record<string, unknown>;
      } catch {
        return invalidCloudflareCatalog();
      }
      const details = Object.values(objectValue(bundle?.extensions));
      const detail = details.length === 1 && details[0] && typeof details[0] === "object" && !Array.isArray(details[0])
        ? details[0] as Record<string, unknown>
        : null;
      if (!detail || !matchesReportIdentity(detail, member) || !hasCompletePublicCoverage(bundle)) return invalidCloudflareCatalog();
      const candidate = catalogFromReleaseReport(bundle, expected);
      if (!candidate) return invalidCloudflareCatalog();
      const candidateFingerprint = JSON.stringify(candidate);
      if (fingerprint && fingerprint !== candidateFingerprint) return invalidCloudflareCatalog();
      rules = candidate;
      fingerprint = candidateFingerprint;
    }
    seen += page.results.length;
  }

  // Recheck membership count and exact active release metadata once at end.
  // A promotion during traversal must not return rules for an old active
  // release. Normal activation never rewrites an existing cohort ID.
  if (!await countMatches(db, releaseId, expectedReports)) return invalidCloudflareCatalog();
  const current = await db.prepare(ACTIVE_RELEASE_SQL).first<Record<string, unknown>>();
  if (!current || RELEASE_FIELDS.split(",").some(field => current[field] !== release[field])) return invalidCloudflareCatalog();
  return { activeObserved: true, catalog: rules ? { ...expected, rules } : null };
}

function matchesReportIdentity(detail: Record<string, unknown>, member: Record<string, unknown>): boolean {
  const rawIdentity = detail.artifact_identity;
  if (rawIdentity !== undefined && (!rawIdentity || typeof rawIdentity !== "object" || Array.isArray(rawIdentity))) return false;
  const identity = objectValue(rawIdentity);
  // Canonical callbacks admit either field spelling, but every explicitly
  // supplied identity field must be a valid string and agree. Do not ignore
  // a malformed alias because another alias happens to match.
  return matchIdentityFields([detail.extension_id, identity.extension_id], String(member.extension_id), true)
    && matchIdentityFields([detail.version, identity.version], String(member.version), false)
    && matchIdentityFields([detail.artifact_sha256, identity.sha256], String(member.artifact_sha256), true);
}

function matchIdentityFields(values: unknown[], expected: string, ignoreCase: boolean): boolean {
  const supplied = values.filter(value => value !== undefined);
  const normalize = (value: string) => ignoreCase ? value.toLowerCase() : value;
  return supplied.length > 0 && supplied.every(value =>
    typeof value === "string" && Boolean(value.trim()) && normalize(value.trim()) === normalize(expected),
  );
}

async function countMatches(db: PrivateDatabase, releaseId: string, expected: number): Promise<boolean> {
  const row = await db.prepare(`
    SELECT COUNT(*) AS member_count FROM (
      SELECT 1 FROM app_scan_publication_release_reports
      WHERE release_id=? LIMIT ?
    )
  `).bind(releaseId, expected + 1).first<Record<string, unknown>>();
  return row?.member_count === expected;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

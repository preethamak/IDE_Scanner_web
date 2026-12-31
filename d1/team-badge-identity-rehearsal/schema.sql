-- OFFLINE REHEARSAL ONLY. Not in either Wrangler migrations_dir.
-- Do not apply to any deployed binding. Empty by construction: a legacy
-- token/scan/version alone is not evidence of provider or platform.
-- This table only stores a structurally valid candidate binding. A separate
-- attested acquisition/issuer must prove provenance and compare the associated
-- badge and scan before a binding can be used. No current code reads it.
CREATE TABLE app_team_badge_release_bindings (
  badge_id TEXT PRIMARY KEY NOT NULL REFERENCES app_team_badges(id) ON DELETE CASCADE,
  scan_id TEXT NOT NULL REFERENCES app_scan_reports(scan_id) ON DELETE CASCADE,
  registry TEXT NOT NULL CHECK (registry IN ('vs-marketplace', 'openvsx')),
  extension_id TEXT NOT NULL CHECK (
    length(extension_id) BETWEEN 3 AND 256
    AND instr(extension_id, char(0)) = 0
    AND extension_id NOT GLOB '*[^a-z0-9_.-]*'
    AND instr(extension_id, '.') BETWEEN 2 AND length(extension_id) - 1
  ),
  version TEXT NOT NULL CHECK (
    length(version) BETWEEN 1 AND 64
    AND instr(version, char(0)) = 0
    AND version NOT GLOB '*[^A-Za-z0-9_.+-]*'
  ),
  target_platform TEXT NOT NULL CHECK (
    length(target_platform) BETWEEN 1 AND 64
    AND instr(target_platform, char(0)) = 0
    AND target_platform GLOB '[a-z0-9]*'
    AND target_platform NOT GLOB '*[^a-z0-9_.-]*'
    AND target_platform NOT IN ('unknown', 'unspecified', 'none', 'null')
  ),
  artifact_sha256 TEXT NOT NULL CHECK (
    length(artifact_sha256) = 64
    AND instr(artifact_sha256, char(0)) = 0
    AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'
  )
);

-- Support referential cleanup of deleted reports without a full table scan.
-- The eventual per-team exact-release uniqueness and reconciliation index are
-- intentionally not introduced until issuer and query plans are verified.
CREATE INDEX app_team_badge_release_bindings_scan_idx
  ON app_team_badge_release_bindings(scan_id);

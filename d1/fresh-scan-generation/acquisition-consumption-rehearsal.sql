-- INACTIVE offline acquisition-consumption rehearsal. Not a D1 migration.
-- The fixture's generation and per-attempt claim timestamp are explicit
-- because app_scan_jobs.started_at is retained across retries.
CREATE TABLE rehearsal_acquisition_scope (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  scan_generation TEXT NOT NULL CHECK(length(scan_generation)=36)
);
CREATE TRIGGER rehearsal_scope_no_replace BEFORE INSERT ON rehearsal_acquisition_scope
WHEN EXISTS (SELECT 1 FROM rehearsal_acquisition_scope)
BEGIN SELECT RAISE(ABORT,'immutable acquisition scope'); END;
CREATE TRIGGER rehearsal_scope_no_update BEFORE UPDATE ON rehearsal_acquisition_scope
BEGIN SELECT RAISE(ABORT,'immutable acquisition scope'); END;
CREATE TRIGGER rehearsal_scope_no_delete BEFORE DELETE ON rehearsal_acquisition_scope
BEGIN SELECT RAISE(ABORT,'immutable acquisition scope'); END;

CREATE TABLE rehearsal_acquisition_claim (
  scan_generation TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES app_scan_jobs(id) ON DELETE RESTRICT,
  attempt_count INTEGER NOT NULL CHECK(attempt_count>0),
  runner_id TEXT NOT NULL,
  github_run_id INTEGER NOT NULL CHECK(github_run_id>0),
  scanner_build TEXT NOT NULL,
  registry TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  target_platform TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  PRIMARY KEY(scan_generation,job_id,attempt_count)
);

-- Exact claim is current, provider-qualified, running, and unpublished.
CREATE VIEW rehearsal_current_acquisition_claim AS
SELECT c.* FROM rehearsal_acquisition_claim c
JOIN rehearsal_acquisition_scope s ON s.singleton=1 AND s.scan_generation=c.scan_generation
JOIN app_scan_jobs j ON j.id=c.job_id
JOIN app_fresh_scan_job_identity i ON i.job_id=j.id
WHERE j.status='running' AND j.attempt_count=c.attempt_count
 AND j.runner_id=c.runner_id AND j.github_run_id=c.github_run_id
 AND j.expected_scanner_build=c.scanner_build AND i.scanner_build=c.scanner_build
 AND i.registry=c.registry AND i.extension_id=c.extension_id
 AND i.version=c.version AND i.target_platform=c.target_platform
 AND lower(j.extension_id)=c.extension_id AND j.version=c.version
 AND j.target_platform=c.target_platform AND j.scan_purpose=i.scan_purpose
 AND j.requested_by IS NULL AND j.profile='deep'
 AND NOT EXISTS(SELECT 1 FROM app_scan_reports r WHERE r.job_id=j.id)
 AND NOT EXISTS(SELECT 1 FROM rehearsal_acquisition_claim newer
   WHERE newer.scan_generation=c.scan_generation AND newer.job_id=c.job_id AND newer.attempt_count>c.attempt_count);

CREATE TRIGGER rehearsal_claim_insert BEFORE INSERT ON rehearsal_acquisition_claim
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_acquisition_claim
   WHERE scan_generation=NEW.scan_generation AND job_id=NEW.job_id AND attempt_count=NEW.attempt_count)
 THEN RAISE(ABORT,'immutable acquisition claim') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_acquisition_claim
   WHERE scan_generation=NEW.scan_generation AND job_id=NEW.job_id AND attempt_count>NEW.attempt_count)
 THEN RAISE(ABORT,'nonmonotonic acquisition claim') END;
 SELECT CASE WHEN NOT EXISTS(
   SELECT 1 FROM rehearsal_acquisition_scope s JOIN app_scan_jobs j ON j.id=NEW.job_id
   JOIN app_fresh_scan_job_identity i ON i.job_id=j.id
   WHERE s.singleton=1 AND s.scan_generation=NEW.scan_generation
    AND j.status='running' AND j.attempt_count=NEW.attempt_count
    AND j.runner_id=NEW.runner_id AND j.github_run_id=NEW.github_run_id
    AND j.expected_scanner_build=NEW.scanner_build AND i.scanner_build=NEW.scanner_build
    AND i.registry=NEW.registry AND i.extension_id=NEW.extension_id
    AND i.version=NEW.version AND i.target_platform=NEW.target_platform
    AND lower(j.extension_id)=NEW.extension_id AND j.version=NEW.version
    AND j.target_platform=NEW.target_platform AND j.scan_purpose=i.scan_purpose
    AND j.requested_by IS NULL AND j.profile='deep'
    AND NOT EXISTS(SELECT 1 FROM app_scan_reports r WHERE r.job_id=j.id))
 THEN RAISE(ABORT,'acquisition claim mismatch') END;
END;
CREATE TRIGGER rehearsal_claim_no_update BEFORE UPDATE ON rehearsal_acquisition_claim
BEGIN SELECT RAISE(ABORT,'immutable acquisition claim'); END;
CREATE TRIGGER rehearsal_claim_no_delete BEFORE DELETE ON rehearsal_acquisition_claim
BEGIN SELECT RAISE(ABORT,'immutable acquisition claim'); END;

-- Append-only receipt tombstone: no bytes, report pointer, or publication state.
CREATE TABLE rehearsal_acquisition_consumption (
  evidence_id TEXT PRIMARY KEY NOT NULL,
  envelope_sha256 TEXT NOT NULL UNIQUE,
  scan_generation TEXT NOT NULL,
  job_id TEXT NOT NULL,
  attempt_count INTEGER NOT NULL,
  authority_id TEXT NOT NULL,
  authority_key_sha256 TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  callback_sha256 TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  artifact_bytes INTEGER NOT NULL CHECK(artifact_bytes>0),
  registry_integrity_sha256 TEXT NOT NULL,
  consumed_at TEXT NOT NULL,
  UNIQUE(scan_generation,job_id,attempt_count),
  FOREIGN KEY(scan_generation,job_id,attempt_count)
    REFERENCES rehearsal_acquisition_claim(scan_generation,job_id,attempt_count) ON DELETE RESTRICT
);
CREATE TRIGGER rehearsal_consumption_insert BEFORE INSERT ON rehearsal_acquisition_consumption
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_acquisition_consumption
   WHERE evidence_id=NEW.evidence_id OR envelope_sha256=NEW.envelope_sha256
     OR (scan_generation=NEW.scan_generation AND job_id=NEW.job_id AND attempt_count=NEW.attempt_count))
 THEN RAISE(ABORT,'acquisition receipt already consumed') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rehearsal_current_acquisition_claim
   WHERE scan_generation=NEW.scan_generation AND job_id=NEW.job_id AND attempt_count=NEW.attempt_count)
 THEN RAISE(ABORT,'acquisition claim mismatch') END;
END;
CREATE TRIGGER rehearsal_consumption_no_update BEFORE UPDATE ON rehearsal_acquisition_consumption
BEGIN SELECT RAISE(ABORT,'immutable acquisition consumption'); END;
CREATE TRIGGER rehearsal_consumption_no_delete BEFORE DELETE ON rehearsal_acquisition_consumption
BEGIN SELECT RAISE(ABORT,'immutable acquisition consumption'); END;

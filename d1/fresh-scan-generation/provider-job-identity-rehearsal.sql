-- INACTIVE fresh-generation rehearsal only. Never apply from active migration dirs.
-- A provider is an asserted acquisition target, not evidence of acquired bytes.
CREATE TABLE app_fresh_scan_job_identity (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES app_scan_jobs(id) ON DELETE CASCADE,
  registry TEXT NOT NULL CHECK(registry IN ('vs-marketplace','openvsx')),
  extension_id TEXT NOT NULL CHECK(
    instr(extension_id,char(0))=0 AND extension_id = lower(extension_id) AND length(extension_id) BETWEEN 3 AND 200
    AND instr(extension_id,'.') > 1
    AND substr(extension_id,1,instr(extension_id,'.')-1) NOT GLOB '*[^a-z0-9_-]*'
    AND substr(extension_id,instr(extension_id,'.')+1) GLOB '[a-z0-9]*'
    AND substr(extension_id,instr(extension_id,'.')+1) NOT GLOB '*[^a-z0-9_.-]*'
    AND extension_id GLOB '[a-z0-9]*'
  ),
  version TEXT NOT NULL CHECK(instr(version,char(0))=0 AND length(version) BETWEEN 1 AND 80 AND version GLOB '[A-Za-z0-9]*' AND version NOT GLOB '*[^A-Za-z0-9.+_-]*'),
  target_platform TEXT NOT NULL CHECK(instr(target_platform,char(0))=0 AND length(target_platform) BETWEEN 1 AND 32 AND target_platform GLOB '[a-z0-9]*' AND target_platform NOT GLOB '*[^a-z0-9-]*'),
  scanner_build TEXT NOT NULL CHECK(instr(scanner_build,char(0))=0 AND length(scanner_build)=40 AND scanner_build NOT GLOB '*[^0-9a-f]*'),
  scan_purpose TEXT NOT NULL CHECK(scan_purpose IN ('benchmark','public_intelligence')),
  CHECK(registry != 'openvsx' OR target_platform='universal')
);
CREATE INDEX app_fresh_scan_job_identity_slot ON app_fresh_scan_job_identity(registry,extension_id,version,target_platform);

-- No provider-less historical row is silently backfilled. Insert only against
-- an exact, active canonical job in the same transaction.
CREATE TRIGGER app_fresh_scan_identity_insert BEFORE INSERT ON app_fresh_scan_job_identity
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM app_fresh_scan_job_identity WHERE job_id=NEW.job_id)
    THEN RAISE(ABORT,'immutable fresh provider identity') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM app_scan_jobs j WHERE j.id=NEW.job_id AND lower(j.extension_id)=NEW.extension_id
      AND j.version=NEW.version AND j.target_platform=NEW.target_platform
      AND j.expected_scanner_build=NEW.scanner_build AND j.scan_purpose=NEW.scan_purpose
      AND j.requested_by IS NULL AND j.profile='deep' AND j.status='queued'
  ) THEN RAISE(ABORT,'fresh provider job parent mismatch') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM app_fresh_scan_job_identity i JOIN app_scan_jobs j ON j.id=i.job_id
      WHERE i.registry=NEW.registry AND i.extension_id=NEW.extension_id AND i.version=NEW.version
        AND i.target_platform=NEW.target_platform AND j.status IN ('queued','running')
  ) THEN RAISE(ABORT,'fresh provider active slot occupied') END;
END;

CREATE TRIGGER app_fresh_scan_identity_immutable BEFORE UPDATE ON app_fresh_scan_job_identity
BEGIN SELECT RAISE(ABORT,'immutable fresh provider identity'); END;

-- Direct sidecar deletion while its parent exists would permit a hidden rebind.
-- A parent delete invokes the FK cascade only after parent removal. This does
-- not authorize deleting any real job or define a retention policy.
CREATE TRIGGER app_fresh_scan_identity_delete BEFORE DELETE ON app_fresh_scan_job_identity
WHEN EXISTS (SELECT 1 FROM app_scan_jobs WHERE id=OLD.job_id)
BEGIN SELECT RAISE(ABORT,'immutable fresh provider identity'); END;

-- A conflicting parent replacement can otherwise silently cascade the sidecar.
CREATE TRIGGER app_fresh_scan_parent_replace BEFORE INSERT ON app_scan_jobs
WHEN EXISTS (SELECT 1 FROM app_fresh_scan_job_identity WHERE job_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'fresh provider job rebind forbidden'); END;

CREATE TRIGGER app_fresh_scan_parent_update_replace BEFORE UPDATE OF id ON app_scan_jobs
WHEN NEW.id<>OLD.id AND EXISTS (SELECT 1 FROM app_fresh_scan_job_identity WHERE job_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'fresh provider job rebind forbidden'); END;

-- Prevent parent job rebind and terminal->active resurrection while a different
-- job occupies the exact provider-qualified slot.
CREATE TRIGGER app_fresh_scan_parent_update BEFORE UPDATE ON app_scan_jobs
WHEN EXISTS (SELECT 1 FROM app_fresh_scan_job_identity WHERE job_id=OLD.id)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM app_fresh_scan_job_identity i WHERE i.job_id=OLD.id AND NEW.id=OLD.id
      AND lower(NEW.extension_id)=i.extension_id AND NEW.extension_id=OLD.extension_id
      AND NEW.version=i.version AND NEW.target_platform=i.target_platform
      AND NEW.expected_scanner_build=i.scanner_build AND NEW.scan_purpose=i.scan_purpose
      AND NEW.requested_by IS NULL AND NEW.profile='deep'
  ) THEN RAISE(ABORT,'fresh provider job rebind forbidden') END;
  SELECT CASE WHEN NEW.status IN ('queued','running') AND EXISTS (
    SELECT 1 FROM app_fresh_scan_job_identity own JOIN app_fresh_scan_job_identity other
      ON other.registry=own.registry AND other.extension_id=own.extension_id
      AND other.version=own.version AND other.target_platform=own.target_platform
      JOIN app_scan_jobs j ON j.id=other.job_id
      WHERE own.job_id=OLD.id AND other.job_id<>OLD.id AND j.status IN ('queued','running')
  ) THEN RAISE(ABORT,'fresh provider active slot occupied') END;
END;

-- Claim adapter must restrict its candidate and returned identity to this
-- exact join. A missing sidecar has no eligible row; no inferred provider.
CREATE VIEW app_fresh_provider_claim_candidates AS
SELECT j.id,j.extension_id,j.version,j.status,j.created_at,j.runner_id,j.github_run_id,j.attempt_count,
       i.registry,i.target_platform,i.scanner_build AS expected_scanner_build,i.scan_purpose
FROM app_scan_jobs j JOIN app_fresh_scan_job_identity i ON i.job_id=j.id
WHERE lower(j.extension_id)=i.extension_id AND j.version=i.version
  AND j.target_platform=i.target_platform AND j.expected_scanner_build=i.scanner_build
  AND j.scan_purpose=i.scan_purpose AND j.requested_by IS NULL AND j.profile='deep'
  AND j.status='queued';

-- INACTIVE local SQLite quarantine planning fixture. Never install as a migration.
-- The report storage generation is explicit, separate from the scan generation.
CREATE TABLE rehearsal_report_storage_scope (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  scan_generation TEXT NOT NULL,
  storage_generation TEXT NOT NULL CHECK(length(storage_generation)=36)
);
CREATE TRIGGER rehearsal_report_scope_insert BEFORE INSERT ON rehearsal_report_storage_scope
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_report_storage_scope)
   OR NOT EXISTS(SELECT 1 FROM rehearsal_acquisition_scope WHERE singleton=1 AND scan_generation=NEW.scan_generation)
 THEN RAISE(ABORT,'report storage scope mismatch or immutable') END;
END;
CREATE TRIGGER rehearsal_report_scope_update BEFORE UPDATE ON rehearsal_report_storage_scope
BEGIN SELECT RAISE(ABORT,'immutable report storage scope'); END;
CREATE TRIGGER rehearsal_report_scope_delete BEFORE DELETE ON rehearsal_report_storage_scope
BEGIN SELECT RAISE(ABORT,'immutable report storage scope'); END;

-- A quarantined projection is not an app_scan_reports row, a terminal job,
-- a manifest member, an object locator, an ACL grant, or publication evidence.
CREATE TABLE rehearsal_report_quarantine (
  quarantine_id TEXT PRIMARY KEY NOT NULL,
  evidence_id TEXT NOT NULL UNIQUE REFERENCES rehearsal_acquisition_consumption(evidence_id) ON DELETE RESTRICT,
  scan_generation TEXT NOT NULL,
  storage_generation TEXT NOT NULL,
  job_id TEXT NOT NULL,
  attempt_count INTEGER NOT NULL,
  registry TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  target_platform TEXT NOT NULL,
  scan_purpose TEXT NOT NULL CHECK(scan_purpose IN ('public_intelligence','benchmark')),
  artifact_sha256 TEXT NOT NULL,
  callback_sha256 TEXT NOT NULL,
  report_payload_sha256 TEXT NOT NULL CHECK(length(report_payload_sha256)=64 AND report_payload_sha256 NOT GLOB '*[^0-9a-f]*'),
  report_payload_bytes INTEGER NOT NULL CHECK(report_payload_bytes>0),
  preview_count INTEGER NOT NULL CHECK(preview_count BETWEEN 0 AND 4),
  created_at TEXT NOT NULL,
  UNIQUE(scan_generation,job_id,attempt_count)
);
CREATE TRIGGER rehearsal_quarantine_insert BEFORE INSERT ON rehearsal_report_quarantine
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_report_quarantine WHERE quarantine_id=NEW.quarantine_id
   OR evidence_id=NEW.evidence_id OR (scan_generation=NEW.scan_generation AND job_id=NEW.job_id AND attempt_count=NEW.attempt_count))
 THEN RAISE(ABORT,'immutable report quarantine') END;
 SELECT CASE WHEN NOT EXISTS(
   SELECT 1 FROM rehearsal_acquisition_consumption r
   JOIN rehearsal_report_storage_scope s ON s.singleton=1 AND s.scan_generation=r.scan_generation
   JOIN rehearsal_current_acquisition_claim c ON c.scan_generation=r.scan_generation AND c.job_id=r.job_id AND c.attempt_count=r.attempt_count
   JOIN app_scan_jobs j ON j.id=c.job_id
   WHERE r.evidence_id=NEW.evidence_id AND r.scan_generation=NEW.scan_generation
     AND s.storage_generation=NEW.storage_generation AND r.job_id=NEW.job_id AND r.attempt_count=NEW.attempt_count
     AND r.artifact_sha256=NEW.artifact_sha256 AND r.callback_sha256=NEW.callback_sha256
     AND c.registry=NEW.registry AND c.extension_id=NEW.extension_id AND c.version=NEW.version
     AND c.target_platform=NEW.target_platform AND j.scan_purpose=NEW.scan_purpose)
 THEN RAISE(ABORT,'report quarantine identity mismatch') END;
END;
CREATE TRIGGER rehearsal_quarantine_update BEFORE UPDATE ON rehearsal_report_quarantine
BEGIN SELECT RAISE(ABORT,'immutable report quarantine'); END;
CREATE TRIGGER rehearsal_quarantine_delete BEFORE DELETE ON rehearsal_report_quarantine
BEGIN SELECT RAISE(ABORT,'immutable report quarantine'); END;

CREATE TABLE rehearsal_report_quarantine_preview (
  quarantine_id TEXT NOT NULL REFERENCES rehearsal_report_quarantine(quarantine_id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  path TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
  object_payload_sha256 TEXT NOT NULL CHECK(length(object_payload_sha256)=64 AND object_payload_sha256 NOT GLOB '*[^0-9a-f]*'),
  object_payload_bytes INTEGER NOT NULL CHECK(object_payload_bytes>0),
  truncated INTEGER NOT NULL CHECK(truncated IN (0,1)),
  PRIMARY KEY(quarantine_id,ordinal),
  UNIQUE(quarantine_id,path)
);
CREATE TRIGGER rehearsal_quarantine_preview_insert BEFORE INSERT ON rehearsal_report_quarantine_preview
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rehearsal_report_quarantine_preview WHERE quarantine_id=NEW.quarantine_id
   AND (ordinal=NEW.ordinal OR path=NEW.path))
 OR NOT EXISTS(SELECT 1 FROM rehearsal_report_quarantine WHERE quarantine_id=NEW.quarantine_id AND NEW.ordinal<preview_count)
 THEN RAISE(ABORT,'immutable or unmatched quarantine preview') END;
END;
CREATE TRIGGER rehearsal_quarantine_preview_update BEFORE UPDATE ON rehearsal_report_quarantine_preview
BEGIN SELECT RAISE(ABORT,'immutable quarantine preview'); END;
CREATE TRIGGER rehearsal_quarantine_preview_delete BEFORE DELETE ON rehearsal_report_quarantine_preview
BEGIN SELECT RAISE(ABORT,'immutable quarantine preview'); END;

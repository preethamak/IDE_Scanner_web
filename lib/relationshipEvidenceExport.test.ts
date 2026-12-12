import { describe, expect, it } from "vitest";
import { exportRelationshipEvidence } from "./relationshipEvidenceExport";

describe("relationship evidence export", () => {
  it("exports only normalized relationship identity and completion evidence", () => {
    const value = exportRelationshipEvidence({
      extension_relationship_inventory: {
        entries: [{ extension_id: "Partner.Child", relationship: "extension_dependency", declared_in: "extensionDependencies", internal_note: "do not export" }],
        resolution: [{ extension_id: "Partner.Child", relationship: "extension_dependency", status: "scanned", resolved_extension_id: "Partner.Child", resolved_version: "1.0.0", resolved_artifact_sha256: "a".repeat(64), error: "do not export" }],
      },
    });
    expect(value).toEqual({
      declared: [{ extension_id: "partner.child", relationship: "extension_dependency" }],
      resolution: [{ extension_id: "partner.child", relationship: "extension_dependency", status: "scanned", resolved_extension_id: "partner.child", resolved_version: "1.0.0", resolved_artifact_sha256: "a".repeat(64) }],
      requires_separate_review: true,
    });
    expect(JSON.stringify(value)).not.toContain("do not export");
  });

  it("does not require separate review when there are no declared children", () => {
    expect(exportRelationshipEvidence({})).toEqual({
      declared: [],
      resolution: [],
      requires_separate_review: false,
    });
  });

  it("requires separate review when a declared child is missing or incomplete", () => {
    expect(exportRelationshipEvidence({ extension_relationship_inventory: { entries: [{ extension_id: "partner.child", relationship: "extension_pack" }], resolution: [] } }).requires_separate_review).toBe(true);
  });
});

it("does not clear review for a mismatched child or export unknown status text", () => {
  const result = exportRelationshipEvidence({
    extension_relationship_inventory: {
      entries: [{ extension_id: "partner.child", relationship: "extensionPack" }],
      resolution: [{ extension_id: "partner.child", relationship: "extension_pack", status: "internal error detail", resolved_extension_id: "partner.other", resolved_version: "1.2.3", resolved_artifact_sha256: "a".repeat(64) }],
    },
  });
  expect(result.declared).toEqual([{ extension_id: "partner.child", relationship: "extension_pack" }]);
  expect(result.resolution[0].status).toBe("not_scanned");
  expect(result.requires_separate_review).toBe(true);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/requestScanEvidence", () => ({ requestScanEvidence: async () => mocks.read }));
import { GET } from "./route";
const context = { params: Promise.resolve({ id: "publisher.extension", version: "1.0.0" }) };
describe("immutable evidence exports", () => {
  beforeEach(() => mocks.read.mockReset());
  it("exports the scan requested by the report, including normalized evidence", async () => {
    mocks.read.mockResolvedValue({ scan: { id: "owned-scan", version: "1.0.0", analysis_status: "complete", artifact_sha256: "a".repeat(64) }, findings: [{ rule_id: "rule" }], dependencies: [{ name: "dep" }] });
    const response = await GET(new Request("https://example.test/export?scanId=owned-scan"), context);
    expect(mocks.read).toHaveBeenCalledWith("publisher.extension", "1.0.0", "owned-scan");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(response.headers.get("cache-control")).toContain("private");
    expect(await response.json()).toMatchObject({ identity: { id: "owned-scan" }, findings: [{ rule_id: "rule" }], dependencies: [{ name: "dep" }] });
  });
  it.each([null, { scan: { id: "partial", analysis_status: "partial" } }])("refuses missing, unauthorized, or incomplete evidence", async (product) => {
    mocks.read.mockResolvedValue(product);
    expect((await GET(new Request("https://example.test/export?scanId=unavailable"), context)).status).toBe(404);
  });
  it("preserves the public version-only export and excludes internal scan fields", async () => {
    mocks.read.mockResolvedValue({ scan: { id: "public-scan", analysis_status: "complete", private_notes: "must never export", source_preview: "secret source", artifact_inventory: { extension_relationship_inventory: { entries: [{ extension_id: "partner.child", relationship: "extensionDependencies" }] } } }, findings: [{ rule_id: "network" }], dependencies: [] });
    const response = await GET(new Request("https://example.test/export"), context);
    expect(mocks.read).toHaveBeenCalledWith("publisher.extension", "1.0.0", undefined);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="guardrails-publisher.extension-1.0.0-evidence.json"');
    const payload = await response.json();
    expect(payload.relationship_evidence).toMatchObject({ declared: [{ extension_id: "partner.child", relationship: "extension_dependency" }], requires_separate_review: true });
    const text = JSON.stringify(payload);
    expect(text).not.toContain("must never export");
    expect(text).not.toContain("secret source");
  });
  it("does not let a parent allow clear a separately scanned blocked child", async () => {
    mocks.read.mockResolvedValue({
      scan: {
        id: "public-scan",
        analysis_status: "complete",
        decision: "allow",
        artifact_inventory: {
          extension_relationship_inventory: {
            entries: [{ extension_id: "partner.child", relationship: "extension_dependency" }],
            resolution: [{
              extension_id: "partner.child",
              relationship: "extension_dependency",
              status: "scanned",
              resolved_extension_id: "partner.child",
              resolved_version: "2.0.0",
              resolved_artifact_sha256: "b".repeat(64),
              decision: "block",
            }],
          },
        },
      },
      findings: [],
      dependencies: [],
    });
    const response = await GET(new Request("https://example.test/export"), context);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.relationship_evidence).toMatchObject({
      resolution: [{
        resolved_extension_id: "partner.child",
        resolved_version: "2.0.0",
        resolved_artifact_sha256: "b".repeat(64),
        status: "scanned",
      }],
      requires_separate_review: true,
    });
    expect(payload.relationship_evidence.resolution[0]).not.toHaveProperty("decision");
  });
});

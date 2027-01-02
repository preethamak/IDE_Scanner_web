import { describe, expect, it } from "vitest";
import { extensionPageModel } from "@/lib/extensionPageModel";

describe("extensionPageModel", () => {
  it("keeps an unscanned release on its public version route", () => {
    expect(extensionPageModel("GitHub.copilot", "1.388.0", null)).toMatchObject({
      hasPublicReport: false,
      decision: "not-scanned",
      reportHref: "/extensions/GitHub.copilot/versions/1.388.0",
      fullAnalysisHref: "/extensions/GitHub.copilot/versions/1.388.0",
    });
  });

  it("uses the immutable report route whenever a scan exists", () => {
    expect(extensionPageModel("GitHub.copilot", "1.388.0", { id: "scan/one", decision: "review" })).toMatchObject({
      hasPublicReport: true,
      decision: "review",
      reportHref: "/extensions/GitHub.copilot/versions/1.388.0",
      fullAnalysisHref: "/extensions/GitHub.copilot/versions/1.388.0/scans/scan%2Fone",
    });
  });
  it("shows only a published scan's explicit recorded time, normalized to UTC", () => {
    const result = (scanned_at: unknown, id = "scan-1") => extensionPageModel("example.extension", "1.0.0", { id, scanned_at, decision: "allow" });
    expect(result("2026-09-30T19:37:31.990+05:30").evidenceRecordedAt).toBe("2026-09-30T14:07:31.990Z");
    for (const invalid of [undefined, null, "2026-09-30", "2026-09-30T14:07:31", "invalid", 0,
      "2026-02-30T14:07:31Z", "2026-02-29T14:07:31Z", "2026-13-01T14:07:31Z",
      "2026-09-30T24:00:00Z", "2026-09-30T12:60:00Z", "2026-09-30T12:00:60Z",
      "2026-09-30T12:00:00+14:01", "2026-09-30T12:00:00+15:00", "2026-09-30T12:00:00+05:60"]) {
      expect(result(invalid).evidenceRecordedAt).toBeNull();
    }
    expect(result("2024-02-29T01:00:00+14:00").evidenceRecordedAt).toBe("2024-02-28T11:00:00.000Z");
    expect(result("2026-09-30T14:07:31Z", "").evidenceRecordedAt).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { mergeReleaseHistory } from "@/lib/marketplaceReleaseHistory";

describe("marketplace release history", () => {
  it("advances to the live release while preserving only same-source evidence", () => {
    const result = mergeReleaseHistory("vs-marketplace", [
      { version: "2.0.0", is_latest: true, scan_state: "not_scanned" },
      { version: "1.0.0", scan_state: "not_scanned" },
    ], [
      { version: "1.0.0", registry: "vs-marketplace", is_latest: true, decision: "allow", latest_scan_id: "historical" },
      { version: "2.0.0", registry: "openvsx", decision: "block", latest_scan_id: "different-artifact" },
      { version: "0.9.0", registry: "vs-marketplace", decision: "review" },
      { version: "pre-release", registry: "vs-marketplace" },
    ]);
    expect(result).toMatchObject([
      { version: "2.0.0", is_latest: true, scan_state: "not_scanned" },
      { version: "1.0.0", is_latest: false, latest_scan_id: "historical" },
      { version: "0.9.0", is_latest: false, decision: "review" },
    ]);
    expect(result[0]).not.toHaveProperty("latest_scan_id");
  });
});

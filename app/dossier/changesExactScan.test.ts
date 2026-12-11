import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactChangesUrl } from "./ChangesSection";

describe("saved report comparison identity", () => {
  it("requests the viewed scan rather than the latest scan for that version", () => {
    const url = new URL(exactChangesUrl("publisher.extension", "1.2.2", "1.2.3+build", "saved/scan+1"), "https://example.test");
    expect(url.pathname).toBe("/api/extensions/publisher.extension/compare");
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: "1.2.2", to: "1.2.3+build", toScanId: "saved/scan+1" });
  });

  it("wires the viewed dossier's immutable scan ID to the changes panel", () => {
    const dossier = readFileSync(new URL("../ExtensionDossier.tsx", import.meta.url), "utf8");
    expect(dossier).toContain("<ChangesSection id={id} current={version} scanId={scan.id} versions={versions}");
  });
});

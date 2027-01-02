import { describe, expect, it } from "vitest";
import { profileWatchAction } from "./profileWatchAction";
import { readExactReleaseIntent } from "./releaseReviewIntent";

const input = { extensionId: "GitHub.copilot", version: "1.388.0", scanId: "b0cbf366-0740-4ea7-986a-1f913a04203a", registry: "vs-marketplace", scanRegistry: "vs-marketplace", scanVersion: "1.388.0" };
describe("profile monitoring navigation", () => {
  it("preserves the exact release without a team or mutation", () => {
    const action = profileWatchAction(input);
    expect(action.href).toMatch(/^\/workspace\?intent=monitor&/);
    expect(readExactReleaseIntent(action.href.split("?")[1])).toEqual({ extensionId: input.extensionId, version: input.version, scanId: input.scanId });
  });
  it("requires an explicit release for absent, malformed or unresolved pins", () => {
    for (const invalid of [{ scanId: undefined }, { scanId: "bad" }, { version: "latest" }, { scanRegistry: undefined }, { scanRegistry: "openvsx" }, { scanVersion: undefined }, { scanVersion: "2.0.0" }])
      expect(profileWatchAction({ ...input, ...invalid }).href).toBe("/monitor?extension=GitHub.copilot");
  });
  it("does not infer provider or forward an Open VSX identity as Marketplace", () => {
    for (const registry of ["openvsx", "", "unknown"]) expect(profileWatchAction({ ...input, registry }).href).toBe("/monitor");
  });
});

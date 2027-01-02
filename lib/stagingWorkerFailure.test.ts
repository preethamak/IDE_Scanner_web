import { describe, expect, it, vi } from "vitest";

vi.mock("../worker", () => ({ default: { fetch: vi.fn(async () => { throw new Error("fixture framework failure"); }) } }));
import stagingWorker from "../staging-worker";

describe("private staging failure boundary", () => {
  it("returns a generic private non-cacheable response when OAuth delegation throws", async () => {
    const response = await stagingWorker.fetch(new Request("https://testui.abscissa.dev/api/auth/github?next=%2Fadmin"), { STAGING_REVISION: "fixture-only" }, { waitUntil: () => {} });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("x-abscissa-revision")).toBe("fixture-only");
    expect(response.headers.has("location")).toBe(false);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.text()).toBe("Private staging is temporarily unavailable.");
  });
});

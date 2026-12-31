import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: vi.fn(),
  first: vi.fn(),
  getCloudflareGuestJob: vi.fn(),
  cloudflareScanProgress: vi.fn(),
  cloudflareGuestTrialStatus: vi.fn(),
  dispatchDeepScan: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ authenticated: mocks.authenticated }));
vi.mock("@/lib/deepScan", () => ({ dispatchDeepScan: mocks.dispatchDeepScan }));
vi.mock("@/lib/supabase", () => ({ serviceDb: vi.fn() }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: vi.fn() }));
vi.mock("@/lib/scanProgress", () => ({ scanProgressColumns: "", scanProgressPayload: vi.fn() }));
vi.mock("@/lib/cloudflareDeepScan", () => ({
  cloudflarePrivateAvailable: () => true,
  getCloudflareGuestJob: mocks.getCloudflareGuestJob,
  cloudflareScanProgress: mocks.cloudflareScanProgress,
  cloudflareGuestTrialStatus: mocks.cloudflareGuestTrialStatus,
  guestTrialToken: () => "fixture-token",
}));
vi.mock("@/lib/cloudflarePrivate", () => ({
  privateDb: () => ({ prepare: () => ({ bind: () => ({ first: mocks.first }) }) }),
}));
vi.mock("@/lib/supabaseGuestTrial", () => ({ getSupabaseGuestJob: vi.fn(), supabaseGuestTrialStatus: vi.fn() }));

import { GET } from "./route";

const request = () => GET(new Request("http://localhost/api/deep-scans/fixture-job"), { params: Promise.resolve({ id: "fixture-job" }) });

describe("Deep Scan progress endpoint", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" } });
  });

  it.each([
    [new Error("Wrapper", { cause: new Error("D1_ERROR: exceeded maximum DB size; private SQL") }), 507, "scan_storage_capacity_exceeded"],
    [new Error("D1_ERROR: daily row read limit; private SQL"), 429, "daily_read_quota"],
    [new Error("D1_ERROR: daily row write limit; private SQL"), 429, "daily_write_quota"],
    [{ code: 7500, message: "private SQL" }, 503, "scan_queue_unavailable"],
  ] as const)("returns typed, sanitized provider failures without inventing progress (%s)", async (error, status, code) => {
    // Check both a failed authorization lookup and a failure after membership was
    // established. Neither should leak a job, mutate it, or report a terminal state.
    mocks.first.mockRejectedValueOnce(error);
    const subscriptionFailure = await request();
    mocks.first.mockResolvedValueOnce({ job_id: "fixture-job" }).mockRejectedValueOnce(error);
    const progressFailure = await request();
    for (const response of [subscriptionFailure, progressFailure]) {
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      if (status === 429) expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      else expect(response.headers.get("retry-after")).toBeNull();
      const body = await response.json();
      expect(body).toMatchObject({ code, error: expect.any(String) });
      expect(JSON.stringify(body)).not.toContain("private SQL");
      expect(body).not.toHaveProperty("id");
      expect(body).not.toHaveProperty("status");
    }
    expect(mocks.cloudflareScanProgress).not.toHaveBeenCalled();
    expect(mocks.dispatchDeepScan).not.toHaveBeenCalled();
  });

  it("sanitizes a guest progress lookup failure without exposing a job", async () => {
    mocks.authenticated.mockResolvedValue({ user: null });
    mocks.getCloudflareGuestJob.mockRejectedValue(new Error("D1_ERROR: SQLITE_FULL"));
    const response = await request();
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({ code: "scan_storage_capacity_exceeded", error: "Scan storage is at capacity; operator intervention is required." });
    expect(mocks.cloudflareGuestTrialStatus).not.toHaveBeenCalled();
    expect(mocks.cloudflareScanProgress).not.toHaveBeenCalled();
  });

  it("keeps missing subscription and guest access boundaries", async () => {
    mocks.first.mockResolvedValueOnce(null);
    expect((await request()).status).toBe(404);
    expect(mocks.first).toHaveBeenCalledTimes(1);
    mocks.authenticated.mockResolvedValue({ user: null });
    mocks.getCloudflareGuestJob.mockResolvedValue(null);
    expect((await request()).status).toBe(401);
    expect(mocks.cloudflareScanProgress).not.toHaveBeenCalled();
  });

  it("still returns real authorized progress", async () => {
    mocks.first.mockResolvedValueOnce({ job_id: "fixture-job" }).mockResolvedValueOnce({ id: "fixture-job", status: "running" });
    mocks.cloudflareScanProgress.mockResolvedValue({ id: "fixture-job", status: "running" });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "fixture-job", status: "running" });
  });

  it("does not turn a semantic error mentioning D1 into a capacity failure", async () => {
    mocks.first.mockRejectedValueOnce(new Error("Invalid advisory cites D1_ERROR and exceeded maximum DB size"));
    const response = await request();
    expect(response.status).toBe(502);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).not.toHaveProperty("code");
  });
});

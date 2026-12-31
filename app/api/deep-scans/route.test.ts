import { beforeEach, describe, expect, it, vi } from "vitest";

const { queueDeepScan, cloudflarePrivateAvailable, authenticated, privateDb, queueCloudflareGuestDeepScan } = vi.hoisted(() => ({
  queueDeepScan: vi.fn(),
  cloudflarePrivateAvailable: vi.fn(),
  authenticated: vi.fn(),
  privateDb: vi.fn(),
  queueCloudflareGuestDeepScan: vi.fn(),
}));
vi.mock("@/lib/deepScan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/deepScan")>();
  return { ...actual, queueDeepScan };
});
vi.mock("@/lib/supabaseServer", () => ({
  serverDb: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  }),
}));
vi.mock("@/lib/supabase", () => ({ serviceDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authenticated }));
vi.mock("@/lib/cloudflareDeepScan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cloudflareDeepScan")>();
  return { ...actual, cloudflarePrivateAvailable, queueCloudflareGuestDeepScan };
});
vi.mock("@/lib/cloudflarePrivate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cloudflarePrivate")>();
  return { ...actual, privateDb };
});

import { GET, POST } from "./route";

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/deep-scans", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Deep Scan request endpoint", () => {
  beforeEach(() => {
    queueDeepScan.mockReset();
    cloudflarePrivateAvailable.mockReset().mockReturnValue(false);
    authenticated.mockReset().mockResolvedValue({ user: { id: "user-1" } });
    privateDb.mockReset();
    queueCloudflareGuestDeepScan.mockReset();
  });

  it("requests a real rescan only when force is explicitly true", async () => {
    queueDeepScan.mockResolvedValue({ id: "job-1", status: "queued" });

    expect(
      (
        await POST(
          request({
            extension_id: "publisher.extension",
            version: "1.2.3",
            force: true,
          }),
        )
      ).status,
    ).toBe(202);
    expect(queueDeepScan).toHaveBeenCalledWith(
      "publisher.extension",
      "1.2.3",
      expect.any(Request),
      "user-1",
      true,
    );

    await POST(
      request({
        extension_id: "publisher.extension",
        version: "1.2.3",
        force: "true",
      }),
    );
    expect(queueDeepScan).toHaveBeenLastCalledWith(
      "publisher.extension",
      "1.2.3",
      expect.any(Request),
      "user-1",
      false,
    );
  });

  it.each([
    [new Error("Wrapper", { cause: new Error("D1_ERROR: exceeded maximum DB size; private SQL") }), 507, "scan_storage_capacity_exceeded"],
    [new Error("D1_ERROR: daily row read limit; private SQL"), 429, "daily_read_quota"],
    [new Error("D1_ERROR: daily row write limit; private SQL"), 429, "daily_write_quota"],
    [{ code: 7500, message: "private SQL" }, 503, "scan_queue_unavailable"],
  ] as const)("sanitizes proven provider errors on the GET and POST entry points (%s)", async (error, status, code) => {
    cloudflarePrivateAvailable.mockReturnValue(true);
    privateDb.mockReturnValue({ prepare: () => ({ bind: () => ({ first: async () => { throw error; } }) }) });
    queueDeepScan.mockRejectedValue(error);
    const get = await GET(new Request("http://localhost/api/deep-scans?extension_id=publisher.extension&version=1.2.3"));
    const post = await POST(request({ extension_id: "publisher.extension", version: "1.2.3" }));
    for (const response of [get, post]) {
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      if (status === 429) expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      else expect(response.headers.get("retry-after")).toBeNull();
      const body = await response.json();
      expect(body).toMatchObject({ code, error: expect.any(String) });
      expect(JSON.stringify(body)).not.toContain("private SQL");
      expect(body).not.toHaveProperty("id");
    }
  });

  it("does not turn a semantic validation message mentioning D1 into a capacity failure", async () => {
    cloudflarePrivateAvailable.mockReturnValue(true);
    queueDeepScan.mockRejectedValue(new Error("Invalid advisory cites D1_ERROR and exceeded maximum DB size"));
    const response = await POST(request({ extension_id: "publisher.extension" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "scan_unavailable" });
    expect(response.headers.get("retry-after")).toBeNull();
  });

  it("reports a guest D1 capacity failure without claiming an accepted job or setting a trial cookie", async () => {
    cloudflarePrivateAvailable.mockReturnValue(true);
    authenticated.mockResolvedValue({ user: null });
    queueCloudflareGuestDeepScan.mockRejectedValue(new Error("D1_ERROR: SQLITE_FULL"));
    const response = await POST(request({ extension_id: "publisher.extension", version: "1.2.3" }));
    expect(response.status).toBe(507);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({ code: "scan_storage_capacity_exceeded", error: "Scan storage is at capacity; operator intervention is required." });
  });

  it("returns a controlled client error for malformed request bodies", async () => {
    const response = await POST(
      new Request("http://localhost/api/deep-scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "scan_unavailable" });
    expect(queueDeepScan).not.toHaveBeenCalled();
  });
});

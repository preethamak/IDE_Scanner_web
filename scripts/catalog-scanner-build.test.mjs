import { describe, expect, it, vi } from "vitest";
import { resolveCatalogScannerBuild } from "./catalog-scanner-build.mjs";

const build = "66aa6ac75971e140e5056cfa1637971a5d1042c8";
const ok = () => Response.json({ sha: build });
const denied = (status, headers = {}) => new Response(null, { status, headers });
const clock = 1_800_000_000_000;
const fixture = (...responses) => {
  const fetchImpl = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) fetchImpl.mockRejectedValueOnce(response);
    else fetchImpl.mockResolvedValueOnce(response);
  }
  const sleep = vi.fn(async () => {});
  return { fetchImpl, sleep, now: () => clock };
};

describe("catalog scanner build resolution", () => {
  it("uses only a valid explicitly supplied SHA and never calls GitHub for it", async () => {
    const f = fixture();
    await expect(resolveCatalogScannerBuild({ ...f, explicitBuild: build.toUpperCase() })).resolves.toBe(build);
    await expect(resolveCatalogScannerBuild({ ...f, explicitBuild: "main" })).rejects.toThrow("identity is invalid");
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });

  it("resolves the canonical main endpoint without credentials", async () => {
    const f = fixture(ok());
    await expect(resolveCatalogScannerBuild(f)).resolves.toBe(build);
    expect(f.fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/preethamak/IDE_Scanner/commits/main",
      expect.objectContaining({ headers: { Accept: "application/vnd.github+json", "User-Agent": "ide-scanner-catalog-refresh" } }),
    );
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it("waits for a rate-limited 403 to reset before retrying", async () => {
    const f = fixture(denied(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(clock / 1000 + 5) }), ok());
    await expect(resolveCatalogScannerBuild(f)).resolves.toBe(build);
    expect(f.sleep.mock.calls).toEqual([[6000]]);
  });

  it("respects the longer retry-after and reset delay", async () => {
    const f = fixture(denied(403, { "retry-after": "2", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(clock / 1000 + 7) }), ok());
    await expect(resolveCatalogScannerBuild(f)).resolves.toBe(build);
    expect(f.sleep.mock.calls).toEqual([[8000]]);
  });

  it("does not retry an ordinary access denial (403)", async () => {
    const f = fixture(denied(403), ok());
    await expect(resolveCatalogScannerBuild(f)).rejects.toThrow("(403)");
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it.each([
    { "retry-after": "120" },
    { "x-ratelimit-remaining": "0" },
    { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(clock / 1000 + 120) },
    { "retry-after": "invalid" },
  ])("fails closed for unavailable/overbudget retry timing %j", async (headers) => {
    const f = fixture(denied(403, headers), ok());
    await expect(resolveCatalogScannerBuild(f)).rejects.toThrow("(403)");
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.sleep).not.toHaveBeenCalled();
  });

  it("waits at least one minute for a 429 without timing headers", async () => {
    const f = fixture(denied(429), ok());
    await expect(resolveCatalogScannerBuild(f)).resolves.toBe(build);
    expect(f.sleep.mock.calls).toEqual([[60000]]);
  });

  it("uses a total wait budget across rate-limit responses", async () => {
    const f = fixture(denied(429, { "retry-after": "40" }), denied(429, { "retry-after": "30" }), ok());
    await expect(resolveCatalogScannerBuild(f)).rejects.toThrow("(429)");
    expect(f.fetchImpl).toHaveBeenCalledTimes(2);
    expect(f.sleep.mock.calls).toEqual([[40000]]);
  });

  it("retries transient server/network failure with bounded backoff", async () => {
    const f = fixture(new Error("socket closed"), denied(503), ok());
    await expect(resolveCatalogScannerBuild(f)).resolves.toBe(build);
    expect(f.sleep.mock.calls).toEqual([[1000], [2000]]);
  });

  it("limits attempts and refuses an invalid successful response", async () => {
    const f = fixture(denied(503), denied(503), denied(503), ok());
    await expect(resolveCatalogScannerBuild(f)).rejects.toThrow("(503)");
    expect(f.fetchImpl).toHaveBeenCalledTimes(3);
    const invalid = fixture(Response.json({ sha: "invalid" }), ok());
    await expect(resolveCatalogScannerBuild(invalid)).rejects.toThrow("identity is invalid");
    expect(invalid.fetchImpl).toHaveBeenCalledTimes(1);
  });
});

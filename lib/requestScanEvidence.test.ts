import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ attachNotice: vi.fn(), auth: vi.fn(), cloudflare: vi.fn(), owned: vi.fn(), ownedExact: vi.fn(), published: vi.fn(), version: vi.fn(), exact: vi.fn(), server: vi.fn(), legacy: {} }));
vi.mock("@/lib/admin/reportNotices", () => ({ attachReportNotice: mocks.attachNotice }));
vi.mock("@/lib/auth", () => ({ authenticated: mocks.auth }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: mocks.cloudflare, getCloudflareAuthorizedVersionProduct: mocks.owned, getCloudflareAuthorizedScanProduct: mocks.ownedExact }));
vi.mock("@/lib/cloudflarePrivate", () => ({ parseCookies: (header: string) => ({ gr_trial: header.split("gr_trial=")[1] || "" }) }));
vi.mock("@/lib/productData", () => ({ getPublishedVersionScanProduct: mocks.published, getVersionProduct: mocks.version, getVersionScanProduct: mocks.exact }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: mocks.server }));
vi.mock("@/lib/supabaseRuntime", () => ({ runtimeSupabase: () => mocks.legacy }));
import { requestScanEvidence } from "./requestScanEvidence";

describe("request-scoped evidence access", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.cloudflare.mockReturnValue(true);
    mocks.attachNotice.mockImplementation(async product => ({ ...product, scan: { ...product.scan, report_notice_availability: "available", assessment_current: false, report_notice: { state: "corrected" } } }));
    mocks.auth.mockRejectedValue(new Error("signed out"));
    mocks.owned.mockResolvedValue(null);
    mocks.ownedExact.mockResolvedValue(null);
    mocks.published.mockResolvedValue(null);
    mocks.version.mockResolvedValue(null);
    mocks.exact.mockResolvedValue(null);
  });
  it("uses subscriber-scoped completed evidence for a signed-in user's version", async () => {
    mocks.auth.mockResolvedValue({ provider: "cloudflare", db: null, user: { id: "owner" } });
    mocks.owned.mockResolvedValue({ scan: { id: "own" } });
    expect(await (await requestScanEvidence(new Request("https://example.test")))!("publisher.extension", "1")).toMatchObject({ scan: { id: "own" } });
    expect(mocks.owned).toHaveBeenCalledWith("publisher.extension", "1", "owner", "");
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("attaches notice exactly once to authorized direct owned results when Compare opts in", async () => {
    mocks.auth.mockResolvedValue({ provider: "cloudflare", db: null, user: { id: "owner" } });
    const raw = { scan: { id: "owned", extension_id: "publisher.extension", version: "1", artifact_sha256: "a".repeat(64), decision: "allow" } };
    mocks.owned.mockResolvedValue(raw);
    const read = await requestScanEvidence(new Request("https://example.test"), { includeOwnedNotice: true });
    expect(await read!("publisher.extension", "1")).toMatchObject({ scan: { id: "owned", decision: "allow", assessment_current: false, report_notice: { state: "corrected" } } });
    expect(mocks.attachNotice).toHaveBeenCalledExactlyOnceWith(raw);
    expect(mocks.published).not.toHaveBeenCalled();
  });

  it("attaches notice only to the authorized guest scan and does not re-read public notices", async () => {
    const read = await requestScanEvidence(new Request("https://example.test", { headers: { cookie: "gr_trial=fixture-token" } }), { includeOwnedNotice: true });
    const raw = { scan: { id: "owned-guest", extension_id: "publisher.extension", version: "1", artifact_sha256: "a".repeat(64) } };
    mocks.ownedExact.mockResolvedValueOnce(raw);
    const publicProduct = { scan: { id: "public", report_notice_availability: "available", assessment_current: true } };
    mocks.published.mockResolvedValueOnce(publicProduct);
    expect(await read!("publisher.extension", "1", "owned-guest")).toMatchObject({ scan: { id: "owned-guest", assessment_current: false } });
    expect(await read!("publisher.extension", "1", "public")).toBe(publicProduct);
    expect(mocks.attachNotice).toHaveBeenCalledExactlyOnceWith(raw);
    expect(await read!("publisher.extension", "1", "denied")).toBeNull();
    expect(mocks.attachNotice).toHaveBeenCalledTimes(1);
  });

  it("does not attach or expose a direct owned result with a mismatched requested identity", async () => {
    const read = await requestScanEvidence(new Request("https://example.test", { headers: { cookie: "gr_trial=fixture-token" } }), { includeOwnedNotice: true });
    mocks.ownedExact.mockResolvedValueOnce({ scan: { id: "other-scan", extension_id: "publisher.extension", version: "1", artifact_sha256: "a".repeat(64) } });
    expect(await read!("publisher.extension", "1", "requested")).toBeNull();
    expect(mocks.attachNotice).not.toHaveBeenCalled();
    expect(mocks.published).not.toHaveBeenCalled();
  });

  it("pins explicit scan IDs and never silently substitutes the latest report", async () => {
    mocks.auth.mockResolvedValue({ provider: "cloudflare", db: null, user: { id: "owner" } });
    const read = await requestScanEvidence(new Request("https://example.test"));
    expect(await read!("publisher.extension", "1", "private-other-user")).toBeNull();
    expect(mocks.exact).toHaveBeenCalledWith("publisher.extension", "1", "private-other-user", mocks.legacy, { skipCloudflareCatalog: true, authorizedUserId: "owner", guestTrialToken: "" });
    expect(mocks.owned).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("limits signed-out visitors to explicitly published exact evidence", async () => {
    const read = await requestScanEvidence(new Request("https://example.test"));
    expect(read.signedIn).toBe(false);
    mocks.published.mockResolvedValueOnce({ scan: { id: "published" } });
    expect(await read("publisher.extension", "1", "published")).toMatchObject({ scan: { id: "published" } });
    expect(await read("publisher.extension", "1", "private")).toBeNull();
    expect(mocks.published).toHaveBeenCalledWith("publisher.extension", "1", "published");
    expect(mocks.published).toHaveBeenCalledWith("publisher.extension", "1", "private");
    expect(mocks.owned).not.toHaveBeenCalled();
    expect(mocks.ownedExact).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
  });
  it("opens only a hash-bound guest-owned exact scan, not an arbitrary scan", async () => {
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=guest-cookie" } });
    const read = await requestScanEvidence(request);
    expect(read?.signedIn).toBe(false);
    mocks.ownedExact.mockResolvedValueOnce({ scan: { id: "own" } });
    expect(await read!("publisher.extension", "1", "own")).toMatchObject({ scan: { id: "own" } });
    expect(await read!("publisher.extension", "1", "other")).toBeNull();
    expect(mocks.ownedExact).toHaveBeenCalledWith("publisher.extension", "1", "own", undefined, "guest-cookie");
    expect(mocks.ownedExact).toHaveBeenCalledWith("publisher.extension", "1", "other", undefined, "guest-cookie");
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
    expect(mocks.server).not.toHaveBeenCalled();
  });
  it("allows an unknown guest token only the same explicitly published version", async () => {
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=unknown-token" } });
    const read = await requestScanEvidence(request);
    mocks.published.mockResolvedValueOnce({ scan: { id: "published" } });
    expect(await read!("publisher.extension", "1")).toMatchObject({ scan: { id: "published" } });
    expect(mocks.owned).toHaveBeenCalledWith("publisher.extension", "1", undefined, "unknown-token");
    expect(mocks.published).toHaveBeenCalledWith("publisher.extension", "1", undefined);
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
  });
  it("does not treat a Cloudflare guest cookie as authentication on the legacy provider", async () => {
    mocks.cloudflare.mockReturnValue(false);
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=guest-cookie" } });
    const read = await requestScanEvidence(request);
    expect(await read("publisher.extension", "1", "private")).toBeNull();
    expect(mocks.owned).not.toHaveBeenCalled();
    expect(mocks.ownedExact).not.toHaveBeenCalled();
  });
  it("retains the caller's RLS client for the Supabase compatibility path", async () => {
    const client = { auth: {} };
    mocks.cloudflare.mockReturnValue(false);
    mocks.auth.mockResolvedValue({ provider: "supabase", db: client, user: { id: "legacy-owner" } });
    await (await requestScanEvidence(new Request("https://example.test")))!("publisher.extension", "1");
    expect(mocks.version).toHaveBeenCalledWith("publisher.extension", "1", client);
    expect(mocks.owned).not.toHaveBeenCalled();
  });
});

import { sealCloudflareTarget } from "@/lib/notificationTargetEnvelope";
import { afterEach, describe, expect, it, vi } from "vitest";

const { privateDb } = vi.hoisted(() => ({ privateDb: vi.fn() }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb, nowIso: () => "2026-11-02T00:00:00.000Z" }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: () => true }));
vi.mock("@/lib/cloudflareTeamDigest", () => ({ queueCloudflareTeamDigests: async () => ({ queued: 0 }) }));
vi.mock("@/lib/runtimeEnv", () => ({ runtimeEnv: (key: string) => ({ NOTIFICATION_CRON_SECRET: "cron-test-secret", MONITORING_ENCRYPTION_KEY: "fake-cron-encryption-key", RESEND_API_KEY: "resend-test-key", NOTIFICATION_FROM_EMAIL: "alerts@example.test" })[key] || "" }));

import { POST } from "./route";

describe("authenticated Cloudflare notification providers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    new Error("D1_ERROR: Exceeded maximum DB size [code: 7500]"),
    { code: 7500, message: "Database size limit exceeded" },
  ])("surfaces a full database without waiting for a quota reset", async (error) => {
    privateDb.mockImplementationOnce(() => { throw error; });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const response = await POST(new Request("https://abscissa.dev/api/cron/notifications", { method: "POST", headers: { authorization: "Bearer cron-test-secret" } }));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    await expect(response.json()).resolves.toEqual({ error: "Notification storage capacity exceeded.", code: "storage_capacity_exceeded" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("defers an explicit daily row-read limit until the UTC reset", async () => {
    privateDb.mockImplementationOnce(() => { throw new Error("D1_ERROR: daily row-read limit exceeded [code: 7500]"); });
    const response = await POST(new Request("https://abscissa.dev/api/cron/notifications", { method: "POST", headers: { authorization: "Bearer cron-test-secret" } }));
    expect(response.status).toBe(202);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(60);
    await expect(response.json()).resolves.toMatchObject({ status: "deferred" });
  });

  it("does not treat an ambiguous 7500 error as an explicit read quota", async () => {
    const error = Object.assign(new Error("D1 operation failed"), { code: 7500 });
    privateDb.mockImplementationOnce(() => { throw error; });
    await expect(POST(new Request("https://abscissa.dev/api/cron/notifications", { method: "POST", headers: { authorization: "Bearer cron-test-secret" } }))).rejects.toBe(error);
  });

  it.each([
    ["email_resend", "owner@example.test", "https://api.resend.com/emails", "Bearer resend-test-key"],
    ["jira_cloud", JSON.stringify({ site: "https://example.atlassian.net", email: "owner@example.test", api_token: "jira-test-token", project_key: "SEC" }), "https://example.atlassian.net/rest/api/3/issue", `Basic ${Buffer.from("owner@example.test:jira-test-token").toString("base64")}`],
  ])("delivers %s through the cron route", async (kind, target, destination, authorization) => {
    const run = vi.fn().mockResolvedValue({});
    privateDb.mockReturnValue({ prepare: (query: string) => ({ bind: () => ({
      all: async () => ({ results: query.startsWith("SELECT") ? [{ id: "delivery-1", kind, target: sealCloudflareTarget(target, "fake-cron-encryption-key"), payload_json: "{}", attempts: 0 }] : [] }), run,
    }) }) });
    const fetch = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetch);
    const response = await POST(new Request("https://abscissa.dev/api/cron/notifications", { method: "POST", headers: { authorization: "Bearer cron-test-secret" } }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ sent: 1, failed: 0, dead_lettered: 0 });
    expect(fetch).toHaveBeenCalledWith(destination, expect.objectContaining({ headers: expect.objectContaining({ Authorization: authorization }) }));
    expect(run).toHaveBeenCalledOnce();
  });
});

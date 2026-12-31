import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/status/route";

const { getSnapshot, getRunner } = vi.hoisted(() => ({ getSnapshot: vi.fn(), getRunner: vi.fn(async () => ({ accepting_requests: false, status: "storage_unavailable", last_seen_at: null as string | null })) }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/deepScanHealth", () => ({ getDeepScanHealth: getRunner }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: () => false }));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => { throw new Error("database unavailable"); } }));
vi.mock("@/lib/cloudflareRegistry", () => ({ getCloudflareRegistryPublication: vi.fn() }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: vi.fn() }));
vi.mock("@/lib/publicRegistrySnapshot", () => ({ getPublicRegistrySnapshot: getSnapshot }));
import { evaluatePublicStatus } from "@/lib/publicStatus";
const ready = {
  accepting_requests: true,
  status: "ready" as const,
  last_seen_at: "2026-08-07T11:00:00.000Z",
};
describe("public product status", () => {
  it("reports operational only when every measured service is healthy", () => {
    const value = evaluatePublicStatus({
      runner: ready,
      newestRegistryRefresh: "2026-08-07T10:00:00.000Z",
      scanFailureRate: 0.01,
      notificationFailureRate: 0,
      databaseReachable: true,
      now: new Date("2026-08-07T11:00:00.000Z"),
    });
    expect(value.overall).toBe("operational");
    expect(value.services).toHaveLength(5);
  });
  it("reports a delayed runner without promising new queue writes", () => {
    const value = evaluatePublicStatus({
      runner: { ...ready, status: "runner_delayed", last_seen_at: "2026-08-06T11:00:00.000Z" },
      newestRegistryRefresh: "2026-08-07T10:00:00.000Z",
      scanFailureRate: 0,
      notificationFailureRate: 0,
      databaseReachable: true,
      now: new Date("2026-08-07T11:00:00.000Z"),
    });
    expect(value.overall).toBe("degraded");
    expect(value.services.find((item) => item.id === "deep-scan")).toMatchObject({
      state: "degraded",
      description: "Scanner-runner health; this check does not verify queue write capacity.",
      detail: "The latest runner heartbeat is delayed. Queue acceptance is unverified; new scan requests may fail or be delayed.",
    });
  });

  it.each([
    ["2026-08-07T10:59:00.000Z", "Runner heartbeat is current; queue write capacity is not verified."],
    ["2026-08-07T09:00:00.000Z", "Runner status is ready, but no current heartbeat is available. Queue write capacity is not verified."],
    ["2026-08-07T12:00:00.000Z", "Runner status is ready, but no current heartbeat is available. Queue write capacity is not verified."],
    [null, "Runner status is ready, but no current heartbeat is available. Queue write capacity is not verified."],
  ] as const)("does not infer queue capacity for runner status ready with heartbeat %s", (lastSeenAt, detail) => {
    const value = evaluatePublicStatus({
      runner: { ...ready, last_seen_at: lastSeenAt },
      newestRegistryRefresh: "2026-08-07T10:00:00.000Z",
      scanFailureRate: 0,
      notificationFailureRate: 0,
      databaseReachable: true,
      now: new Date("2026-08-07T11:00:00.000Z"),
    });
    expect(value.services.find((item) => item.id === "deep-scan")).toMatchObject({ state: "operational", detail });
  });

  it("reports unknown instead of inventing a healthy result", () => {
    const value = evaluatePublicStatus({
      runner: ready,
      newestRegistryRefresh: null,
      scanFailureRate: null,
      notificationFailureRate: null,
      databaseReachable: true,
    });
    expect(value.overall).toBe("unknown");
    expect(
      value.services.filter((item) => item.state === "unknown"),
    ).toHaveLength(3);
  });
  it("does not mark an unconfigured notification pipeline as unknown", () => {
    const value = evaluatePublicStatus({
      runner: ready,
      newestRegistryRefresh: "2026-08-07T10:00:00.000Z",
      scanFailureRate: 0,
      notificationFailureRate: null,
      notificationConfigured: false,
      databaseReachable: true,
      now: new Date("2026-08-07T11:00:00.000Z"),
    });
    expect(value.overall).toBe("operational");
    expect(value.services.find((item) => item.id === "notifications")).toMatchObject({
      state: "operational",
      detail: "No notification channels are configured; no deliveries are pending.",
    });
  });
  it("lets an active incident degrade healthy service checks", () => {
    const value = evaluatePublicStatus({
      runner: ready,
      newestRegistryRefresh: new Date().toISOString(),
      scanFailureRate: 0,
      notificationFailureRate: 0,
      databaseReachable: true,
      incidents: [
        {
          id: "1",
          title: "Delayed alerts",
          status: "monitoring",
          impact: "minor",
          started_at: new Date().toISOString(),
          resolved_at: null,
          summary: "Delivery recovery is being monitored.",
        },
      ],
    });
    expect(value.overall).toBe("degraded");
  });

  it.each(["not-a-date", "2026-08-07T12:00:00.000Z"])(
    "does not treat invalid or future source timestamp %s as healthy",
    (newestRegistryRefresh) => {
      const status = evaluatePublicStatus({
        runner: ready,
        newestRegistryRefresh,
        scanFailureRate: 0,
        notificationFailureRate: 0,
        databaseReachable: true,
        now: new Date("2026-08-07T11:00:00.000Z"),
      });
      expect(status.services.find((item) => item.id === "registry")).toMatchObject({
        state: "unknown",
        detail: "No registry source refresh timestamp is available.",
      });
    },
  );

  it("uses the index timestamp without implying report freshness", () => {
    const value = evaluatePublicStatus({
      runner: ready,
      newestRegistryRefresh: "2026-08-07T10:00:00.000Z",
      scanFailureRate: 0,
      notificationFailureRate: 0,
      databaseReachable: true,
      now: new Date("2026-08-07T11:00:00.000Z"),
    });
    expect(value.services.find((item) => item.id === "registry")).toMatchObject({
      state: "operational",
      detail: "Last registry index refresh 1 hr ago.",
    });
  });
});

describe("public status API with mirror fallback", () => {
  it("exposes the honest delayed-runner message through the public GET contract", async () => {
    getRunner.mockResolvedValueOnce({ accepting_requests: true, status: "runner_delayed", last_seen_at: "2026-08-06T11:00:00.000Z" });
    getSnapshot.mockResolvedValueOnce({
      generated_at: new Date().toISOString(),
      metrics: { freshness: { "vs-marketplace": new Date().toISOString(), openvsx: null } },
    });
    const response = await GET();
    expect(response.status).toBe(200);
    const value = await response.json();
    expect(value.overall).toBe("degraded");
    expect(value.services.find((item: { id: string }) => item.id === "deep-scan")).toMatchObject({
      state: "degraded",
      detail: "The latest runner heartbeat is delayed. Queue acceptance is unverified; new scan requests may fail or be delayed.",
    });
  });

  it("does not infer source freshness from a newly generated mirror of old scans", async () => {
    getSnapshot.mockResolvedValueOnce({
      generated_at: new Date().toISOString(),
      metrics: { freshness: { "vs-marketplace": null, openvsx: null } },
      inventory: { totals: { lastScannedAt: "2026-09-30T14:00:00.000Z" } },
    });
    const response = await GET();
    expect(response.status).toBe(200);
    const status = await response.json();
    expect(status.services.find((item: { id: string }) => item.id === "registry")).toMatchObject({
      state: "unknown",
      detail: "No registry source refresh timestamp is available.",
    });
    expect(status.services.find((item: { id: string }) => item.id === "analysis")).toMatchObject({
      name: "Scan execution",
      state: "unknown",
      detail: "No recent scan sample is available.",
    });
  });

  it("uses a stale valid source instead of a future timestamp from another source", async () => {
    const now = Date.now();
    const stale = new Date(now - 48 * 60 * 60_000).toISOString();
    const future = new Date(now + 24 * 60 * 60_000).toISOString();
    getSnapshot.mockResolvedValueOnce({
      generated_at: new Date(now).toISOString(),
      metrics: { freshness: { "vs-marketplace": stale, openvsx: future } },
      inventory: { totals: { lastScannedAt: "2026-09-30T14:00:00.000Z" } },
    });
    const status = await (await GET()).json();
    expect(status.services.find((item: { id: string }) => item.id === "registry")).toMatchObject({
      state: "degraded",
      detail: "Last registry index refresh 48 hr ago.",
    });
    expect(status.services.find((item: { id: string }) => item.id === "analysis")).toMatchObject({
      state: "unknown",
    });
  });

  it("keeps a current source index separate from analysis completion", async () => {
    const now = new Date().toISOString();
    getSnapshot.mockResolvedValueOnce({
      generated_at: now,
      metrics: { freshness: { "vs-marketplace": now, openvsx: null } },
      inventory: { totals: { lastScannedAt: "2026-09-30T14:00:00.000Z" } },
    });
    const status = await (await GET()).json();
    expect(status.services.find((item: { id: string }) => item.id === "registry")).toMatchObject({
      state: "operational",
      description: "Marketplace discovery and registry index refresh; not report age.",
    });
    expect(status.services.find((item: { id: string }) => item.id === "analysis")).toMatchObject({
      state: "unknown",
      description: "Observed scan outcomes during the last 24 hours; not published-report freshness.",
    });
    expect(status.overall).not.toBe("operational");
  });
});

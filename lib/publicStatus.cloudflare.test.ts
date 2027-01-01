import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/status/route";

const { prepare } = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/deepScanHealth", () => ({
  getDeepScanHealth: async () => ({ accepting_requests: true, status: "ready", last_seen_at: new Date().toISOString() }),
}));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: () => true }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: () => ({ prepare }) }));
vi.mock("@/lib/cloudflareRegistry", () => ({
  getCloudflareRegistryPublication: async () => ({ generated_at: new Date().toISOString() }),
}));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => { throw new Error("unexpected Supabase path"); } }));
vi.mock("@/lib/publicRegistrySnapshot", () => ({ getPublicRegistrySnapshot: async () => null }));

let deliveries: Array<{ status: string }> | Error;
let teams: Array<{ state_json?: string }> | Error;

function rows<T>(value: T[] | Error) {
  return async () => {
    if (value instanceof Error) throw value;
    return { results: value };
  };
}
beforeEach(() => {
  deliveries = [];
  teams = [];
  prepare.mockReset();
  prepare.mockImplementation((query: string) => {
    if (query.startsWith("SELECT EXISTS")) return { first: async () => ({ ok: 1 }) };
    if (query.includes("FROM app_scan_jobs")) return { bind: () => ({ all: rows([{ status: "complete" }]) }) };
    if (query.includes("FROM app_notification_deliveries")) return { bind: () => ({ all: rows(deliveries) }) };
    if (query.includes("FROM app_team_state")) return { all: rows(teams) };
    throw new Error("Unexpected status query");
  });
});
async function notification() {
  const res = await GET();
  const status = await res.json();
  return { overall: status.overall, service: status.services.find((item: { id: string }) => item.id === "notifications") };
}

describe("Cloudflare public status GET", () => {
  it("retains the measured healthy no-config case", async () => {
    expect(await notification()).toMatchObject({
      overall: "operational",
      service: { state: "operational", detail: "No notification channels are configured; no deliveries are pending." },
    });
  });
  it.each(["teams", "deliveries", "both"] as const)("does not call %s probe failure an idle healthy pipeline", async (which) => {
    if (which !== "deliveries") teams = new Error("team store unavailable");
    if (which !== "teams") deliveries = new Error("delivery store unavailable");
    expect(await notification()).toMatchObject({
      overall: "unknown",
      service: { state: "unknown", detail: "No recent delivery sample is available." },
    });
  });
  it("does not interpret malformed team state as known unconfigured", async () => {
    teams = [{ state_json: "invalid" }];
    expect(await notification()).toMatchObject({ overall: "unknown", service: { state: "unknown" } });
  });
  it.each([null, "invalid", [], { enabled: true }, { enabled: "false", kind: "generic_webhook", target: "fixture" }, { enabled: true, kind: "unknown", target: "fixture" }].map((entry) => [entry]))("does not infer idle from malformed channel %j", async (entry) => {
    teams = [{ state_json: JSON.stringify({ channels: [{ enabled: false }, entry] }) }];
    expect(await notification()).toMatchObject({ overall: "unknown", service: { state: "unknown" } });
  });
  it("retains confirmed explicitly disabled channels", async () => {
    teams = [{ state_json: JSON.stringify({ channels: [{ enabled: false }] }) }];
    expect(await notification()).toMatchObject({ overall: "operational", service: { state: "operational" } });
  });
  it("does not infer idle from a missing channels field", async () => {
    teams = [{ state_json: "{}" }];
    expect(await notification()).toMatchObject({ overall: "unknown", service: { state: "unknown" } });
  });
  it("does not claim healthy when an enabled channel has no samples", async () => {
    teams = [{ state_json: JSON.stringify({ channels: [{ enabled: true, kind: "generic_webhook", target: "fixture" }] }) }];
    expect(await notification()).toMatchObject({ overall: "unknown", service: { state: "unknown" } });
  });
  it("preserves observed failed deliveries even when configuration lookup fails", async () => {
    teams = new Error("team store unavailable");
    deliveries = [{ status: "dead_letter" }];
    expect(await notification()).toMatchObject({ overall: "outage", service: { state: "outage" } });
  });
});

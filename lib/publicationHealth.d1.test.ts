import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  jobResult: { value: {} as unknown },
  deliveryResult: { value: {} as unknown },
}));
vi.mock("@/lib/deepScanHealth", () => ({
  getDeepScanHealth: async () => ({ status: "ready", last_seen_at: new Date().toISOString() }),
}));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: () => true }));
vi.mock("@/lib/cloudflareRegistry", () => ({
  getCloudflareRegistrySection: () => { throw new Error("unexpected registry fallback"); },
}));
vi.mock("@/lib/supabase", () => ({
  serviceDb: () => { throw new Error("unexpected Supabase path"); },
}));
vi.mock("@/lib/cloudflarePrivate", () => ({
  privateDb: () => ({
    prepare(query: string) {
      return {
        bind() { return this; },
        async first() {
          if (query.includes("app_scan_publication_releases")) return {
            id: "release", expected_reports: 1, activated_at: new Date().toISOString(),
            accuracy_gate_corpus_id: "holdout", accuracy_gate_corpus_version: "1",
            accuracy_gate_sha256: "a".repeat(64),
          };
          if (query.includes("app_scan_publication_release_reports")) return {
            count: 1, newest_scan_at: new Date().toISOString(),
          };
          throw new Error("unexpected first query");
        },
        async all() {
          if (query.includes("app_scan_jobs")) return mocks.jobResult.value;
          if (query.includes("app_notification_deliveries")) return mocks.deliveryResult.value;
          throw new Error("unexpected all query");
        },
      };
    },
  }),
}));

import { getPublicationHealth } from "@/lib/publicationHealth";

describe("Cloudflare operational health samples", () => {
  beforeEach(() => {
    mocks.jobResult.value = {
      success: true, results: [{ status: "complete", count: 9 }, { status: "failed", count: 1 }],
    };
    mocks.deliveryResult.value = { success: true, results: [{ status: "sent", count: 1 }] };
  });

  it("preserves exactly 10% as the existing healthy threshold", async () => {
    await expect(getPublicationHealth()).resolves.toMatchObject({
      healthy: true, scan_failure_rate: 0.1, notification_failure_rate: 0,
    });
  });

  it("keeps valid counts above 10% unhealthy", async () => {
    mocks.jobResult.value = { results: [{ status: "complete", count: "9" }, { status: "failed", count: "2" }] };
    await expect(getPublicationHealth()).resolves.toMatchObject({
      healthy: false, reasons: ["Scan failure rate exceeds 10 percent."],
    });
  });

  it("does not treat a successful empty result or queued/running/pending work as a success", async () => {
    mocks.jobResult.value = { success: true, results: [{ status: "queued", count: 3 }, { status: "running", count: 1 }] };
    mocks.deliveryResult.value = { success: true, results: [{ status: "pending", count: 2 }] };
    await expect(getPublicationHealth()).resolves.toMatchObject({
      healthy: false, scan_failure_rate: null, notification_failure_rate: null,
    });
    mocks.jobResult.value = { success: true, results: [] };
    mocks.deliveryResult.value = { results: [{ status: "sent", count: 0 }] };
    await expect(getPublicationHealth()).resolves.toMatchObject({
      healthy: false, scan_failure_rate: null, notification_failure_rate: null,
    });
  });

  it("counts only known terminal outcomes without diluting rates with queued work", async () => {
    mocks.jobResult.value = { results: [
      { status: "complete", count: 9 }, { status: "failed", count: 1 },
      { status: "queued", count: 900 }, { status: "running", count: 100 },
    ] };
    mocks.deliveryResult.value = { results: [
      { status: "sent", count: 8 }, { status: "failed", count: 1 },
      { status: "dead_letter", count: 1 }, { status: "pending", count: 900 },
    ] };
    await expect(getPublicationHealth()).resolves.toMatchObject({
      healthy: false, scan_failure_rate: 0.1, notification_failure_rate: 0.2,
      reasons: ["Notification failure rate exceeds 10 percent."],
    });
  });

  function malformed(success: string, nonterminal: string): Array<[string, unknown]> {
    return [
      ["provider failure", { success: false, results: [{ status: success, count: 1 }] }],
      ["malformed success flag", { success: "true", results: [] }],
      ["missing rows", {}],
      ["null rows", { results: null }],
      ["invalid row", { results: [null] }],
      ["invalid status", { results: [{ status: null, count: 1 }] }],
      ["whitespace status", { results: [{ status: " failed", count: 1 }] }],
      ["unknown status", { results: [{ status: success, count: 1 }, { status: "terminall", count: 2 }] }],
      ["mixed case status", { results: [{ status: success, count: 1 }, { status: "FAILED", count: 2 }] }],
      ["null count", { results: [{ status: "failed", count: null }] }],
      ["boolean count", { results: [{ status: "failed", count: true }] }],
      ["empty count", { results: [{ status: "failed", count: "" }] }],
      ["whitespace count", { results: [{ status: "failed", count: " 1" }] }],
      ["fraction count", { results: [{ status: "failed", count: 0.5 }] }],
      ["noncanonical numeric string", { results: [{ status: "failed", count: "1.0" }] }],
      ["negative count", { results: [{ status: "failed", count: -1 }] }],
      ["aggregate overflow", { results: [{ status: success, count: Number.MAX_SAFE_INTEGER }, { status: "failed", count: 1 }] }],
      ["duplicate status group", { results: [{ status: success, count: 1 }, { status: success, count: 1 }] }],
      ["corrupt nonterminal count", { results: [{ status: nonterminal, count: "invalid" }] }],
    ];
  }

  it.each(malformed("complete", "queued"))("rejects malformed scan evidence: %s", async (_label, value) => {
    mocks.jobResult.value = value;
    await expect(getPublicationHealth()).rejects.toThrow("Invalid D1 operational sample.");
  });

  it.each(malformed("sent", "pending"))("rejects malformed delivery evidence: %s", async (_label, value) => {
    mocks.deliveryResult.value = value;
    await expect(getPublicationHealth()).rejects.toThrow("Invalid D1 operational sample.");
  });

  it.each(["sent", "dead_letter", "pending", "incomplete", "skipped"])("rejects non-job status %s as scan evidence", async (status) => {
    mocks.jobResult.value = { results: [{ status, count: 1 }] };
    await expect(getPublicationHealth()).rejects.toThrow("Invalid D1 operational sample.");
  });

  it.each(["queued", "running", "complete", "incomplete", "skipped", "sending"])("rejects non-D1-delivery status %s", async (status) => {
    mocks.deliveryResult.value = { results: [{ status, count: 1 }] };
    await expect(getPublicationHealth()).rejects.toThrow("Invalid D1 operational sample.");
  });
});

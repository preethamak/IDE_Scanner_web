import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyReleaseHealth } from "../scripts/verify-release-health.mjs";

describe("classifyReleaseHealth", () => {
  it("passes a healthy release response", () => {
    expect(classifyReleaseHealth(200, { healthy: true, reasons: [] })).toMatchObject({ outcome: "pass" });
  });

  it("warns when only the runner heartbeat is delayed", () => {
    expect(
      classifyReleaseHealth(503, {
        healthy: false,
        runner_status: "runner_delayed",
        current_report_count: 250,
        scan_failure_rate: 0.1,
        notification_failure_rate: 0.05,
        reasons: ["Deep Scan runner is runner_delayed."],
      }),
    ).toMatchObject({ outcome: "warn" });
  });

  it("fails for missing release data or unavailable configuration", () => {
    expect(
      classifyReleaseHealth(503, {
        healthy: false,
        reasons: ["No active public classification release.", "Deep Scan runner is configuration_unavailable."],
      }),
    ).toMatchObject({ outcome: "fail" });
  });

  it("warns catalog refresh when a recent sample is absent without treating it as a passing launch check", () => {
    const body = { healthy: false, runner_status: "ready", current_report_count: 23, scan_failure_rate: null, notification_failure_rate: null, reasons: ["Scan failure rate is unavailable or invalid.", "Notification failure rate is unavailable or invalid."] };
    expect(classifyReleaseHealth(503, body)).toMatchObject({ outcome: "warn" });
    expect(classifyReleaseHealth(503, { ...body, reasons: [...body.reasons, "No active public classification release."] })).toMatchObject({ outcome: "fail" });
  });

  it("warns when the runner and pipelines are healthy but an older publication manifest is stale", () => {
    expect(
      classifyReleaseHealth(503, {
        healthy: false,
        current_report_count: 23,
        runner_status: "ready",
        scan_failure_rate: 0,
        notification_failure_rate: 0,
        reasons: [
          "Active release is missing published reports.",
          "Public scan corpus is older than 30 hours.",
        ],
      }),
    ).toMatchObject({ outcome: "warn" });
  });
});

const stale = "Public scan corpus is older than 30 hours.";
const unavailableScan = "Scan failure rate is unavailable or invalid.";
const unavailableDelivery = "Notification failure rate is unavailable or invalid.";
const delayed = "Deep Scan runner is runner_delayed.";
const missing = { healthy: false, runner_status: "ready", current_report_count: 250, scan_failure_rate: null, notification_failure_rate: null, reasons: [stale, unavailableScan, unavailableDelivery] };

describe("catalog health diagnostic honesty", () => {
  it("rejects a nominal healthy result with contradictory or absent reasons", () => {
    expect(classifyReleaseHealth(200, { healthy: true, reasons: [stale] }).outcome).toBe("fail");
    expect(classifyReleaseHealth(200, { healthy: true }).outcome).toBe("fail");
  });

  it("includes each actual safe blocker without claiming verification", () => {
    const result = classifyReleaseHealth(503, { ...missing, runner_status: "runner_delayed", reasons: [...missing.reasons, delayed] });
    expect(result.outcome).toBe("warn");
    for (const reason of [stale, unavailableScan, unavailableDelivery, delayed, "Launch health remains unverified."]) {
      expect(result.message).toContain(reason);
    }
  });

  it("fails contradictory missing samples and runner status", () => {
    expect(classifyReleaseHealth(503, { ...missing, reasons: [stale, unavailableScan] }).outcome).toBe("fail");
    expect(classifyReleaseHealth(503, { ...missing, runner_status: "runner_delayed" }).outcome).toBe("fail");
    expect(classifyReleaseHealth(503, { ...missing, reasons: [...missing.reasons, delayed] }).outcome).toBe("fail");
  });

  it("requires consistent fields even for runner-only or delayed-stale warnings", () => {
    const runnerOnly = { ...missing, runner_status: "runner_delayed", scan_failure_rate: 0.1, notification_failure_rate: 0.05, reasons: [delayed] };
    for (const body of [
      { ...runnerOnly, runner_status: "ready" },
      { ...runnerOnly, runner_status: "storage_unavailable" },
      { ...runnerOnly, scan_failure_rate: 0.1001 },
      { ...runnerOnly, notification_failure_rate: -0.01 },
      { ...runnerOnly, scan_failure_rate: null },
      { ...runnerOnly, scan_failure_rate: undefined },
      { ...runnerOnly, notification_failure_rate: "0" },
      { ...runnerOnly, current_report_count: "250" },
      { ...runnerOnly, current_report_count: 0 },
      { ...runnerOnly, reasons: [stale] },
      { ...runnerOnly, reasons: [delayed, unavailableScan] },
      { ...runnerOnly, reasons: [delayed, "Active release is missing published reports."] },
    ]) {
      expect(classifyReleaseHealth(503, body).outcome).toBe("fail");
    }
    const valid = classifyReleaseHealth(503, runnerOnly);
    expect(valid.outcome).toBe("warn");
    expect(valid.message).not.toContain("queued scans remain accepted");
    expect(valid.message).toContain("Launch health remains unverified.");
    expect(classifyReleaseHealth(503, { ...runnerOnly, reasons: [delayed, stale] }).outcome).toBe("warn");
    expect(classifyReleaseHealth(503, { ...runnerOnly, runner_status: "ready", reasons: [stale] }).outcome).toBe("warn");
    expect(classifyReleaseHealth(503, { ...missing, notification_failure_rate: 0.05, reasons: [stale, unavailableScan] }).outcome).toBe("warn");
  });

  it("never reports arbitrary body or reason content in failed diagnostics", () => {
    const result = classifyReleaseHealth(503, { ...missing, secret: "PRIVATE_BODY", reasons: [...missing.reasons, "PRIVATE_REASON"] });
    expect(result.outcome).toBe("fail");
    expect(result.message).toContain(stale);
    expect(result.message).toContain("Unrecognized health reason.");
    expect(result.message).not.toContain("PRIVATE");
  });

  it("runs the real CLI for healthy, stale idle, fatal and redirect responses without leaking the token", async () => {
    let mode = "idle";
    let redirectHits = 0;
    const observed: string[] = [];
    const target = createServer((_request, response) => {
      redirectHits++;
      response.end(JSON.stringify({ healthy: true, reasons: [] }));
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress === "string") throw new Error("No target address");
    const server = createServer((request, response) => {
      observed.push(String(request.headers["x-guardrails-health-token"]));
      if (mode === "redirect") {
        response.writeHead(302, { Location: `http://127.0.0.1:${targetAddress.port}/other` });
        response.end();
        return;
      }
      response.writeHead(mode === "healthy" ? 200 : 503, { "Content-Type": "application/json" });
      response.end(JSON.stringify(mode === "healthy" ? { healthy: true, reasons: [] } : mode === "fatal" ? { ...missing, sensitive: "PRIVATE_BODY", reasons: [...missing.reasons, "PRIVATE_REASON"] } : missing));
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No server address");
      const run = () => promisify(execFile)(process.execPath, [fileURLToPath(new URL("../scripts/verify-release-health.mjs", import.meta.url))], {
        env: { ...process.env, LAUNCH_HEALTH_URL: `http://127.0.0.1:${address.port}`, LAUNCH_HEALTH_SECRET: "FIXTURE_TOKEN", VERCEL_AUTOMATION_BYPASS_SECRET: "" },
      });
      const idle = await run();
      for (const reason of [stale, unavailableScan, unavailableDelivery, "Launch health remains unverified."]) expect(idle.stderr).toContain(reason);
      expect(idle.stdout).not.toContain("passed");
      mode = "healthy";
      expect((await run()).stdout).toContain("Public release health passed.");
      for (const failure of ["fatal", "redirect"]) {
        mode = failure;
        const result = await run().then(() => null, (error) => error);
        expect(result?.code).toBe(1);
        expect(result?.stderr).not.toMatch(/PRIVATE_|FIXTURE_TOKEN/);
        expect(result?.stderr).toContain(failure === "fatal" ? "Unrecognized health reason." : "network, timeout, or redirect");
      }
      expect(observed).toEqual(Array(4).fill("FIXTURE_TOKEN"));
      expect(redirectHits).toBe(0);
    } finally {
      await Promise.all([new Promise<void>((resolve) => server.close(() => resolve())), new Promise<void>((resolve) => target.close(() => resolve()))]);
    }
  }, 15_000);
});

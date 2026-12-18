import { describe, expect, it } from "vitest";
import worker from "../../agent-pilot-worker";

const base = "https://agent-pilot.abscissa.dev";
const env = {
  AGENT_DISPOSABLE_PILOT: "1",
  AGENT_SITE_ORIGIN: base,
  AGENT_ISSUER: "https://agent-issuer.vercel.app",
  ABSCISSA_AGENT_DATA: {},
  AGENT_CLIENT_ID: "68153e79-422e-4ec4-8320-3b773380d09e",
  AGENT_PKCS8: "policy-tests-only",
};
describe("isolated hosted pilot routing", () => {
  it("fails closed until activated and never offers personal authentication", async () => {
    const page = await worker.fetch(new Request(base), env);
    expect(page.headers.get("x-robots-tag")).toContain("noindex");
    expect(await page.text()).toContain("Hosted authentication is not active yet");
    expect((await worker.fetch(new Request(base + "/auth/agent/status"), env)).status).toBe(404);
    const active = { ...env, AGENT_ENABLED: "1" };
    expect(await (await worker.fetch(new Request(base), active)).text()).toContain('href="/auth/agent/start"');
    expect((await worker.fetch(new Request(base + "/auth/agent/status"), active)).status).toBe(200);
    for (const path of ["/api/auth/github", "/admin", "/api/teams", "/api/scans", "/api/auth/session"])
      expect((await worker.fetch(new Request(base + path), active)).status).toBe(404);
    expect((await worker.fetch(new Request("https://abscissa.dev"), active)).status).toBe(404);
    expect((await worker.fetch(new Request("https://testui.abscissa.dev"), active)).status).toBe(404);
  });
});

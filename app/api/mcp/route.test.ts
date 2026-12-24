import { beforeEach, describe, expect, it, vi } from "vitest";

const { getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog, lookupGateVerdict, isValidGateCheck, rankAlternatives, publicDb, getActiveRuleCatalog, getPublicStatus, mcpOAuthToken } = vi.hoisted(() => ({
  getBadgeDecision: vi.fn(),
  getPublicVersionSummary: vi.fn(),
  getPublicAnalysisHistory: vi.fn(),
  getPublicInventory: vi.fn(),
  getPublishedVersionScanProduct: vi.fn(),
  listCatalog: vi.fn(),
  lookupGateVerdict: vi.fn(),
  isValidGateCheck: vi.fn(),
  rankAlternatives: vi.fn(),
  publicDb: vi.fn(),
  getActiveRuleCatalog: vi.fn(),
  getPublicStatus: vi.fn(),
  mcpOAuthToken: vi.fn(),
}));

vi.mock("@/lib/productData", () => ({ getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog }));
vi.mock("@/lib/gateLookup", () => ({ lookupGateVerdict, isValidGateCheck, formatGateResult: (_check: unknown, scan: { decision?: string; fixture_gate_fail?: boolean }) => ({ decision: scan.decision, verdict: scan.fixture_gate_fail ? "fail" : scan.decision === "block" ? "fail" : "pass" }) }));
vi.mock("@/lib/alternatives", () => ({ rankAlternatives }));
vi.mock("@/lib/supabase", () => ({ publicDb }));
vi.mock("@/lib/trustTiers", () => ({ deriveTrustTier: vi.fn(() => ({ tier: "verified", summary: "Verified" })) }));
vi.mock("@/lib/activeRuleCatalog", () => ({ getActiveRuleCatalog }));
vi.mock("@/lib/publicStatus", () => ({ getPublicStatus }));
vi.mock("@/lib/mcpOAuth", () => ({ mcpOAuthToken }));

import { GET, OPTIONS, POST } from "./route";

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://abscissa.dev/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("public MCP endpoint", () => {
  beforeEach(() => {
    delete process.env.MCP_ACCESS_TOKEN;
    delete process.env.MCP_REQUIRE_AUTH;
    vi.clearAllMocks();
    isValidGateCheck.mockReturnValue(true);
    mcpOAuthToken.mockResolvedValue(null);
  });

  it("advertises read-only tools with schemas and safety annotations", async () => {
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(body.result.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "check_extension_risk", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "find_reputable_alternatives", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "search_vscode_extensions", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_extension_release", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "compare_extension_releases", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "list_published_extension_scans", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_guardrails_analysis_rules", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_extension_inventory", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_capability_graph", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_capability_policy", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_security_posture", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
    ]));
  });

  it("publishes public product resources and guided review prompts", async () => {
    const resourcesResponse = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
    const resources = await resourcesResponse.json();
    expect(resources.result.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ uri: "guardrails://product/overview", mimeType: "text/markdown" }),
      expect.objectContaining({ uri: "guardrails://analysis/evidence-boundary" }),
    ]));

    const readResponse = await POST(request({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "guardrails://analysis/evidence-boundary" } }));
    await expect(readResponse.json()).resolves.toMatchObject({ result: { contents: [expect.objectContaining({ text: expect.stringContaining("unreviewed") })] } });

    const promptResponse = await POST(request({ jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "review_vscode_extension", arguments: { extension: "ms-python.python", version: "1.2.3" } } }));
    await expect(promptResponse.json()).resolves.toMatchObject({ result: { messages: [expect.objectContaining({ content: expect.objectContaining({ text: expect.stringContaining("ms-python.python version 1.2.3") }) })] } });
    const policyPrompt = await POST(request({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "review_workspace_capability_policy", arguments: { workspace_id: "workspace-1" } } }));
    await expect(policyPrompt.json()).resolves.toMatchObject({ result: { messages: [expect.objectContaining({ content: expect.objectContaining({ text: expect.stringContaining("export hash") }) })] } });
  });

  it("uses only published exact evidence for anonymous resources and comparisons", async () => {
    getPublishedVersionScanProduct.mockResolvedValue(null);
    const evidence = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "guardrails://extensions/p.ext/versions/1/evidence" } }));
    const comparison = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "compare_extension_releases", arguments: { extension: "p.ext", from_version: "1", to_version: "2" } } }));
    expect(getPublishedVersionScanProduct).toHaveBeenCalledWith("p.ext", "1");
    expect(getPublishedVersionScanProduct).toHaveBeenCalledWith("p.ext", "2");
    expect([evidence.status, comparison.status]).toEqual([200, 200]);
    expect(await evidence.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("advertises and serves bounded exact-release evidence resources", async () => {
    const templatesResponse = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/templates/list" }));
    await expect(templatesResponse.json()).resolves.toMatchObject({ result: { resourceTemplates: [expect.objectContaining({ uriTemplate: "guardrails://extensions/{extension}/versions/{version}/evidence", mimeType: "application/json" })] } });

    getPublishedVersionScanProduct.mockResolvedValue({
      scan: { id: "scan-1", analysis_status: "complete", extension_id: "ms-python.python", version: "1.2.3", artifact_sha256: "a".repeat(64), decision: "review", source_preview: "must not export" },
      findings: [{ rule_id: "network", summary: "Network access", raw_evidence: "must not export" }],
    });
    const response = await POST(request({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "guardrails://extensions/ms-python.python/versions/1.2.3/evidence" } }));
    const body = await response.json();
    const payload = JSON.parse(body.result.contents[0].text);
    expect(payload).toMatchObject({ schema_version: "guardrails-mcp-release-evidence-v1", identity: { artifact_sha256: "a".repeat(64) }, findings: [{ rule_id: "network" }] });
    expect(JSON.stringify(payload)).not.toContain("must not export");
  });

  it("refuses an exact-release resource without a completed public analysis", async () => {
    getPublishedVersionScanProduct.mockResolvedValue({ scan: { analysis_status: "incomplete" } });
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "guardrails://extensions/ms-python.python/versions/1.2.3/evidence" } }));
    await expect(response.json()).resolves.toMatchObject({ error: { code: -32602, message: expect.stringContaining("No completed public analysis") } });
  });

  it("challenges unauthenticated workspace calls with protected-resource metadata", async () => {
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_workspace_extension_inventory", arguments: { workspace_id: "workspace-id" } } }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource/api/mcp");
    expect(response.headers.get("www-authenticate")).toContain("workspace:read");
  });

  it("serves the full public extension-analysis surface through structured tools", async () => {
    listCatalog.mockResolvedValue([{ id: "ms-python.python", display_name: "Python", publisher: "Microsoft", publisher_verified: true }]);
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_vscode_extensions", arguments: { query: "python" } } }));
    const body = await response.json();
    expect(body.result.structuredContent).toMatchObject({ query: "python", extensions: [expect.objectContaining({ extension: "ms-python.python" })] });
  });

  it("compares two exact releases and fails closed when the candidate is unreviewed", async () => {
    getPublishedVersionScanProduct.mockResolvedValueOnce({ scan: { id: "scan-old", extension_id: "sample.extension", version: "1.0.0", analysis_status: "complete", decision: "allow", severity: "low", coverage_percent: 100, artifact_sha256: "a".repeat(64) }, findings: [{ rule_id: "network-request" }] }).mockResolvedValueOnce({ version: { version: "2.0.0" }, scan: null, findings: [] });
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "compare_extension_releases", arguments: { extension: "sample.extension", from_version: "1.0.0", to_version: "2.0.0" } } }));
    await expect(response.json()).resolves.toMatchObject({ result: { structuredContent: { from: { analysis_state: "analyzed", decision: "allow" }, to: { analysis_state: "unreviewed" }, evidence_comparable: false, changes: { artifact_sha256: null, removed_finding_ids: null }, recommendation: "needs human review" } } });
  });

  const exactScan = (version: string) => {
    const sha = (version === "1.0.0" ? "a" : "b").repeat(64);
    return { id: `fixture-${version}`, extension_id: "sample.extension", version,
      analysis_status: "complete", artifact_sha256: sha,
      artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: sha, verified: true },
      decision: "allow", severity: "low", coverage_percent: 100,
      analysis_coverage: { required_providers_complete: true },
      report_notice_availability: "available", assessment_current: true, report_notice: null };
  };
  const exactDetails = { files: [{ path: "fixture.js", sha256: "a".repeat(64) }], dependencies: [] };
  const currentGate = (decision = "allow") => ({ scan_id: "fixture-2.0.0", verdict: decision === "allow" ? "pass" : "fail", decision,
    checked: { extension_id: "sample.extension", version: "2.0.0", artifact_sha256: "b".repeat(64), registry: "vs-marketplace", target_platform: "linux-x64" } });
  const compareRequest = () => request({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "compare_extension_releases", arguments: { extension: "sample.extension", from_version: "1.0.0", to_version: "2.0.0" } } });

  it.each(["corrected", "withdrawn", "under_review"])("never recommends a %s historical Allow as current", async state => {
    const from = exactScan("1.0.0");
    const target = exactScan("2.0.0");
    getPublishedVersionScanProduct.mockResolvedValueOnce({ ...exactDetails, scan: from, findings: [{ rule_id: "old" }] }).mockResolvedValueOnce({
      ...exactDetails,
      scan: { ...target, assessment_current: false, report_notice: { scan_id: target.id, extension_id: target.extension_id, version: target.version, artifact_sha256: target.artifact_sha256, state, public_note: "Fixture correction.", private_field: "fixture-private-note" } },
      findings: [{ rule_id: "new" }]
    });
    const body = await (await POST(compareRequest())).json();
    expect(body.result.structuredContent).toMatchObject({
      from: { scan_id: from.id, assessment_state: "notice_clear" }, to: { scan_id: target.id, decision: "allow", assessment_state: state, assessment_current: false, report_notice: { state, public_note: "Fixture correction." }, artifact_sha256: target.artifact_sha256 },
      evidence_comparable: true, changes: { assessment_state: true, added_finding_ids: ["new"], removed_finding_ids: ["old"] }, recommendation: "needs human review"
    });
    expect(JSON.stringify(body)).not.toContain("fixture-private-note");
    expect(body.result.structuredContent.to.report_url).toContain("/versions/2.0.0/scans/" + target.id);
  });

  it.each([
    ["baseline notice unavailable", { report_notice_availability: "unavailable" }, {}, "needs human review"],
    ["candidate incomplete", {}, { analysis_status: "incomplete" }, "needs human review"],
    ["candidate notice unavailable", {}, { report_notice_availability: "unavailable" }, "needs human review"],
    ["candidate gate fails", {}, { fixture_gate_fail: true }, "needs human review"],
    ["candidate low coverage", {}, { coverage_percent: 50 }, "needs human review"],
    ["negative artifact verification", {}, { artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: "b".repeat(64), verified: false } }, "needs human review"],
    ["different provider", {}, { artifact_identity: { registry: "openvsx", target_platform: "linux-x64", sha256: "b".repeat(64) } }, "needs human review"],
    ["different platform", {}, { artifact_identity: { registry: "vs-marketplace", target_platform: "darwin-arm64", sha256: "b".repeat(64) } }, "needs human review"],
    ["current candidate blocked", {}, { decision: "block" }, "do not recommend"],
    ["both current and gate passes", {}, {}, "safe to recommend"],
  ] as Array<[string, Record<string, unknown>, Record<string, unknown>, string]>)("uses current evidence and exact gate rather than historical decision alone: %s", async (_label, baseline, candidate, recommendation) => {
    lookupGateVerdict.mockResolvedValue(currentGate(candidate.decision === "block" ? "block" : "allow"));
    getPublishedVersionScanProduct.mockResolvedValueOnce({ ...exactDetails, scan: { ...exactScan("1.0.0"), ...baseline }, findings: [] })
      .mockResolvedValueOnce({ ...exactDetails, scan: { ...exactScan("2.0.0"), ...candidate }, findings: [] });
    const payload = (await (await POST(compareRequest())).json()).result.structuredContent;
    expect(payload.recommendation).toBe(recommendation);
    if (candidate.analysis_status === "incomplete") expect(payload).toMatchObject({ evidence_comparable: false, changes: { added_finding_ids: null, removed_finding_ids: null }, to: { analysis_state: "incomplete" } });
  });

  it("keeps summary-only exact reports visible without fabricating removed findings or approving the release", async () => {
    getPublishedVersionScanProduct.mockResolvedValueOnce({ ...exactDetails, scan: exactScan("1.0.0"), findings: [{ rule_id: "existing" }] })
      .mockResolvedValueOnce({ scan: exactScan("2.0.0"), detail_state: "summary_only", findings: [], files: [], dependencies: [] });
    const payload = (await (await POST(compareRequest())).json()).result.structuredContent;
    expect(payload).toMatchObject({ to: { scan_id: "fixture-2.0.0", detail_state: "summary_only", decision: "allow" }, evidence_comparable: false, changes: { added_finding_ids: null, removed_finding_ids: null }, recommendation: "needs human review" });
    expect(lookupGateVerdict).not.toHaveBeenCalled();
  });

  it("does not leak a mismatched release report or use another registry/platform as release evidence", async () => {
    const other = { ...exactScan("2.0.0"), extension_id: "other.extension", id: "private-mismatch" };
    getPublishedVersionScanProduct.mockResolvedValueOnce({ ...exactDetails, scan: exactScan("1.0.0"), findings: [] })
      .mockResolvedValueOnce({ ...exactDetails, scan: other, findings: [{ rule_id: "private-mismatch" }] });
    const payload = (await (await POST(compareRequest())).json()).result.structuredContent;
    expect(payload).toMatchObject({ to: { scan_id: null, identity_state: "mismatch", analysis_state: "unverified" }, evidence_comparable: false, recommendation: "needs human review" });
    expect(JSON.stringify(payload)).not.toContain("private-mismatch");
    expect(lookupGateVerdict).not.toHaveBeenCalled();
  });

  it("requires the configured early-access bearer token", async () => {
    process.env.MCP_ACCESS_TOKEN = "early-access-secret";
    const unauthorized = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    const authorized = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer early-access-secret" }));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain("Bearer");
    expect(authorized.status).toBe(200);
  });

  it("accepts a valid OAuth workspace token when the early-access token is configured", async () => {
    process.env.MCP_ACCESS_TOKEN = "early-access-secret";
    mcpOAuthToken.mockResolvedValue({ userId: "user-1", clientId: "client-1", scopes: ["workspace:read"], resource: "https://abscissa.dev/api/mcp", expiresAt: "2026-10-22T12:00:00.000Z" });

    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer mcp_access_workspace" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: {} });
  });

  it("fails closed when authentication is required without a configured token", async () => {
    process.env.MCP_REQUIRE_AUTH = "true";
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(response.status).toBe(503);
  });

  it("rejects oversized streamed payloads before JSON-RPC dispatch", async () => {
    const response = await POST(request("x".repeat(64 * 1024 + 1)));
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ error: { code: -32600 } });
  });

  it("rejects malformed JSON-RPC envelopes before dispatch", async () => {
    const invalidMessages = [
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: { unexpected: true }, method: "ping" },
      { jsonrpc: "2.0", id: 1, method: "" },
      { jsonrpc: "2.0", id: 1, method: "ping", params: [] },
    ];

    for (const message of invalidMessages) {
      const response = await POST(request(message));
      await expect(response.json()).resolves.toMatchObject({ error: { code: -32600 } });
    }
  });

  it("keeps the endpoint stateless and advertises supported methods", async () => {
    expect((await GET()).status).toBe(405);
    const options = OPTIONS();
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("POST, OPTIONS");
  });
});

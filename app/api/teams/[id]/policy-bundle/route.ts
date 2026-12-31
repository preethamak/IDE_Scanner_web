import { NextResponse } from "next/server";
import { authenticated } from "@/lib/auth";
import { cloudflareExtensionPolicyDecisions } from "@/lib/cloudflareExtensionPolicyDecisions";
import { getWorkspaceState } from "@/lib/cloudflareWorkspace";
import { serviceDb } from "@/lib/supabase";
import { buildExtensionPolicyBundle, type ExtensionPolicyDecisionRow } from "@/lib/extensionPolicy";
import { requireTeamRole } from "@/lib/teams";
import { teamApiError } from "@/lib/teamApiError";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    const { user, provider } = await authenticated(request);
    const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin", "analyst", "viewer"]);

    const decisions = provider === "cloudflare"
      ? await cloudflareExtensionPolicyDecisions((await getWorkspaceState(id)).decisions)
      : await supabaseDecisions(id);
    const bundle = buildExtensionPolicyBundle(id, decisions);
    const format = new URL(request.url).searchParams.get("format") || "guardrails";
    if (format === "vscode") {
      return new Response(
        `${JSON.stringify(bundle.enforcement.vscode.settings, null, 2)}\n`,
        { headers: downloadHeaders("guardrails-vscode-settings.json", "application/json") },
      );
    }
    if (format !== "guardrails") {
      return NextResponse.json({ error: "format must be guardrails or vscode." }, { status: 400 });
    }
    return new Response(`${JSON.stringify(bundle, null, 2)}\n`, {
      headers: downloadHeaders("guardrails-enterprise-policy.json", "application/json"),
    });
  } catch (error) {
    const failure = teamApiError(error, "Enterprise policy export is temporarily unavailable.");
    return NextResponse.json({ error: failure.error }, { status: failure.status });
  }
}

async function supabaseDecisions(teamId: string): Promise<ExtensionPolicyDecisionRow[]> {
  const db = serviceDb();
  const pageSize = 1000;
  const decisions: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < 100_000; offset += pageSize) {
    const decisionResult = await db
      .from("team_decisions")
      .select("id,scan_id,extension_id,version,decision,rationale,updated_at")
      .eq("team_id", teamId)
      .order("updated_at", { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (decisionResult.error) throw decisionResult.error;
    const page = decisionResult.data || [];
    decisions.push(...page);
    if (page.length < pageSize) break;
    if (offset + pageSize >= 100_000) throw new Error("Enterprise policy contains more than 100,000 decisions; export was refused to avoid truncation.");
  }
  const scanIds = [...new Set(decisions.map((row) => String(row.scan_id || "")).filter(Boolean))];
  if (!scanIds.length) return decisions as ExtensionPolicyDecisionRow[];
  const scans = new Map<string, Record<string, unknown>>();
  for (let offset = 0; offset < scanIds.length; offset += 500) {
    const scanResult = await db
      .from("scans")
      .select("id,extension_id,version,artifact_sha256,scanner_build,policy_version,score_schema_version,analysis_status,coverage_percent,risk_score,malware_score,public_outcome,capabilities,capability_assessment,artifact_inventory")
      .in("id", scanIds.slice(offset, offset + 500));
    if (scanResult.error) throw scanResult.error;
    for (const row of scanResult.data || []) scans.set(String(row.id), row);
  }
  return decisions.map((row) => {
    const scan = scans.get(String(row.scan_id || "")) || null;
    const exact = scan && sameRelease(scan, String(row.extension_id || ""), String(row.version || "")) ? scan : null;
    return {
      ...row,
      ...(exact || {}),
      artifact_identity_match: Boolean(exact),
    };
  }) as ExtensionPolicyDecisionRow[];
}

function downloadHeaders(filename: string, contentType: string): HeadersInit {
  return {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store",
    "X-GuardRails-Export": "enterprise-policy-v1",
  };
}

function sameRelease(row: Record<string, unknown>, extensionId: string, version: string): boolean {
  return String(row.extension_id || "").toLowerCase() === extensionId.toLowerCase()
    && String(row.version || "") === version;
}

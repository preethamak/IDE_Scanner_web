import { apiKeyUsageRecord } from "@/lib/apiKeyUsage";
import { hashApiKey } from "@/lib/apiKeys";
import { AuthenticationError } from "@/lib/auth";
import { EntitlementError, workspaceEntitlements } from "@/lib/entitlements";
import { serviceDb } from "@/lib/supabase";
import { lookupCloudflareApiKey, LEGACY_API_KEY_SCOPES, parseScopeList, type ApiKeyScope } from "@/lib/cloudflareApiKeys";

export type ApiKeyAuth = { teamId: string; keyId: string; provider: "cloudflare" | "supabase"; scopes: ApiKeyScope[] };

/**
 * Authenticates a request against a workspace `api_keys` row (distinct from
 * `authenticated()` in lib/auth.ts, which only accepts Supabase session
 * JWTs). Bulk, machine-to-machine endpoints use this instead.
 */
export async function authenticatedByApiKey(request: Request, requiredScope?: ApiKeyScope): Promise<ApiKeyAuth> {
  const raw = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() || "";
  if (!raw) throw new AuthenticationError("Provide an API key as: Authorization: Bearer <key>.");
  const cloudflare = await lookupCloudflareApiKey(raw, requiredScope);
  if (cloudflare.status === "denied") throw new AuthenticationError("This API key is invalid or does not have the required scope.");
  if (cloudflare.status === "authenticated") return { ...cloudflare.key, provider: "cloudflare" };
  const db = serviceDb();
  const { data, error } = await db
    .from("api_keys")
    .select("id,team_id,revoked_at,scopes")
    .eq("key_hash", hashApiKey(raw))
    .maybeSingle();
  if (error) throw error;
  if (!data || data.revoked_at) throw new AuthenticationError("This API key is invalid or has been revoked.");

  const scopes = parseScopeList(data.scopes);
  if (!scopes.length || scopes.some(scope => !LEGACY_API_KEY_SCOPES.includes(scope)) || (requiredScope && !scopes.includes(requiredScope))) throw new AuthenticationError("This API key does not have the required scope.");
  const entitlements = await workspaceEntitlements(data.team_id);
  if (entitlements.plan === "free") {
    throw new EntitlementError("ENTITLEMENT_REQUIRED", "Bulk API access requires the Team plan or higher.");
  }

  void Promise.allSettled([
    db.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id),
    db.from("api_key_usage").insert(apiKeyUsageRecord({ teamId: data.team_id, keyId: data.id, request })),
  ]);

  return { teamId: data.team_id, keyId: data.id, provider: "supabase", scopes };
}

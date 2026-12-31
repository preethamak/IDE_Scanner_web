import { NextResponse } from "next/server";
import { authenticated, AuthenticationError } from "@/lib/auth";
import { normalizeMarketplaceId } from "@/lib/marketplace";
import { serviceDb } from "@/lib/supabase";
import { serverDb } from "@/lib/supabaseServer";
import { DeepScanUnavailableError, queueDeepScan, queueSupabaseGuestDeepScan } from "@/lib/deepScan";
import { scanProgressColumns, scanProgressPayload } from "@/lib/scanProgress";
import { cloudflareGuestTrialStatus, cloudflarePrivateAvailable, cloudflareScanProgress, getCloudflareGuestJobForRelease, GuestTrialLimitError, guestTrialToken as cloudflareGuestTrialToken, guestTrialCookie as cloudflareGuestTrialCookie, queueCloudflareGuestDeepScan } from "@/lib/cloudflareDeepScan";
import { newSessionToken, privateDb } from "@/lib/cloudflarePrivate";
import { guestTrialCookie, guestTrialToken, getSupabaseGuestJobForRelease, newGuestTrialToken, supabaseGuestTrialStatus } from "@/lib/supabaseGuestTrial";
import { DeepScanUnsupportedError } from "@/lib/deepScanSupport";
import { classifyD1ScanQueueError, isD1ProviderError, scanQueueFailureResponse } from "@/lib/d1ScanQueueError";
import { freshScanGenerationRequested, FreshScanGenerationUnavailableError, scanGenerationUnavailableResponse } from "@/lib/scanGenerationState";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function scanStorageFailure(error: unknown) {
  if (!isD1ProviderError(error)) return null;
  const response = scanQueueFailureResponse(classifyD1ScanQueueError(error));
  return NextResponse.json(response.body, { status: response.status, headers: response.headers });
}

async function cloudflareAuthenticatedUser(request: Request) {
  try {
    return (await authenticated(request)).user;
  } catch (error) {
    if (freshScanGenerationRequested() && !(error instanceof AuthenticationError)) throw error;
    return null;
  }
}

export async function GET(request: Request) {
  try {
    if (cloudflarePrivateAvailable()) {
      // Validate generation topology before auth can be mistaken for a guest
      // or any fallback provider can interpret the request.
      if (freshScanGenerationRequested()) privateDb();
      const url = new URL(request.url);
      const extensionId = normalizeMarketplaceId(url.searchParams.get("extension_id") || "");
      const version = (url.searchParams.get("version") || "").trim();
      const user = await cloudflareAuthenticatedUser(request);
      if (!user) {
        const guestJob = await getCloudflareGuestJobForRelease(extensionId, version, cloudflareGuestTrialToken(request));
        const trial = await cloudflareGuestTrialStatus(request);
        if (guestJob) return NextResponse.json({ ...(await cloudflareScanProgress(guestJob)), guest_trial_available: trial.available, guest_trial_remaining: trial.remaining, guest_trial_limit: trial.limit, guest_trial_window_days: trial.window_days });
        return NextResponse.json({ guest_trial_available: trial.available, guest_trial_remaining: trial.remaining, guest_trial_limit: trial.limit, guest_trial_window_days: trial.window_days, auth_required: !trial.available });
      }
      const db = privateDb();
      const job = await db.prepare(`SELECT j.* FROM app_scan_jobs j JOIN app_scan_job_subscribers s ON s.job_id=j.id WHERE s.user_id=? AND j.extension_id=? ${version ? "AND j.version=?" : ""} ORDER BY j.created_at DESC LIMIT 1`).bind(...(version ? [user.id, extensionId, version] : [user.id, extensionId])).first<Record<string, unknown>>();
      return job ? NextResponse.json(await cloudflareScanProgress(job)) : new NextResponse(null, { status: 204 });
    }
    const db = await serverDb();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) {
      const token = guestTrialToken(request) || newGuestTrialToken();
      const url = new URL(request.url);
      const extensionId = normalizeMarketplaceId(url.searchParams.get("extension_id") || "");
      const version = (url.searchParams.get("version") || "").trim();
      try {
        const guestJob = await getSupabaseGuestJobForRelease(extensionId, version, request);
        const trial = await supabaseGuestTrialStatus(request);
        const response = guestJob
          ? NextResponse.json({
              ...(await scanProgressPayload(serviceDb(), guestJob)),
              guest_trial_available: trial.available,
              guest_trial_remaining: trial.remaining,
              guest_trial_limit: trial.limit,
              guest_trial_window_days: trial.window_days,
            })
          : NextResponse.json({
              guest_trial_available: trial.available,
              guest_trial_remaining: trial.remaining,
              guest_trial_limit: trial.limit,
              guest_trial_window_days: trial.window_days,
              auth_required: !trial.available,
            });
        response.headers.append("Set-Cookie", guestTrialCookie(token, request));
        return response;
      } catch {
        return NextResponse.json(
          { error: "Sign in to view Deep Scan progress.", code: "auth_required" },
          { status: 401 },
        );
      }
    }
    const url = new URL(request.url);
    const extensionId = normalizeMarketplaceId(
      url.searchParams.get("extension_id") || "",
    );
    const version = (url.searchParams.get("version") || "").trim();
    const service = serviceDb();
    const subscriptions = await service
      .from("scan_job_subscribers")
      .select("job_id")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (subscriptions.error) throw subscriptions.error;
    const jobIds = (subscriptions.data || []).map((item) =>
      String(item.job_id),
    );
    if (!jobIds.length) return new NextResponse(null, { status: 204 });
    let query = service
      .from("scan_jobs")
      .select(scanProgressColumns)
      .in("id", jobIds)
      .eq("extension_id", extensionId)
      .order("created_at", { ascending: false })
      .limit(1);
    if (version) query = query.eq("version", version);
    const result = await query.maybeSingle();
    if (result.error) throw result.error;
    return result.data
      ? NextResponse.json(await scanProgressPayload(service, result.data))
      : new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof FreshScanGenerationUnavailableError) return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
    const storage = scanStorageFailure(error);
    if (storage) return storage;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Scan lookup failed." },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json().catch(() => ({}))) as {
      extension_id?: string;
      version?: string;
      force?: boolean;
    };
    if (cloudflarePrivateAvailable()) {
      // Existing dispatch cannot target the staging generation. Do not
      // create user/guest jobs or consume a trial in this rehearsal.
      if (freshScanGenerationRequested()) {
        privateDb();
        return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
      }
      const user = await cloudflareAuthenticatedUser(request);
      const extensionId = normalizeMarketplaceId(String(payload.extension_id || ""));
      if (!user) {
        const token = cloudflareGuestTrialToken(request) || newSessionToken();
        const result = await queueCloudflareGuestDeepScan(extensionId, payload.version?.trim() || undefined, request, token, payload.force === true);
        const response = NextResponse.json(result, { status: String(result.status) === "complete" ? 200 : 202 });
        response.headers.append("Set-Cookie", cloudflareGuestTrialCookie(token, undefined, request));
        return response;
      }
      const result = await queueDeepScan(extensionId, payload.version?.trim() || undefined, request, user.id, payload.force === true);
      return NextResponse.json(result, { status: String(result.status) === "complete" ? 200 : 202 });
    }
    const db = await serverDb();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) {
      const token = guestTrialToken(request) || newGuestTrialToken();
      const result = await queueSupabaseGuestDeepScan(
        normalizeMarketplaceId(String(payload.extension_id || "")),
        payload.version?.trim() || undefined,
        request,
        token,
        payload.force === true,
      );
      const response = NextResponse.json(result, {
        status: String(result.status) === "complete" ? 200 : 202,
      });
      response.headers.append("Set-Cookie", guestTrialCookie(token, request));
      return response;
    }
    const extensionId = normalizeMarketplaceId(
      String(payload.extension_id || ""),
    );
    const result = await queueDeepScan(
      extensionId,
      payload.version?.trim() || undefined,
      request,
      user.id,
      payload.force === true,
    );
    return NextResponse.json(result, {
      status: String(result.status) === "complete" ? 200 : 202,
    });
  } catch (error) {
    if (error instanceof FreshScanGenerationUnavailableError) return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
    if (error instanceof GuestTrialLimitError || (error instanceof Error && error.name === "GuestTrialLimitError")) return NextResponse.json({ error: error.message, code: "guest_trial_exhausted" }, { status: 429 });
    if (error instanceof DeepScanUnsupportedError || (error instanceof Error && error.name === "DeepScanUnsupportedError")) return NextResponse.json({ error: error.message, code: "scan_unsupported" }, { status: 422 });
    if (
      error instanceof DeepScanUnavailableError ||
      (error instanceof Error && error.name === "DeepScanUnavailableError")
    )
      return NextResponse.json(
        {
          error: "Deep Scan is temporarily unavailable.",
          code: "configuration_unavailable",
        },
        { status: 503 },
      );
    const storage = scanStorageFailure(error);
    if (storage) return storage;
    const message =
      error instanceof Error
        ? error.message
        : "Deep Scan could not be requested.";
    return NextResponse.json(
      { error: message, code: "scan_unavailable" },
      { status: 400 },
    );
  }
}

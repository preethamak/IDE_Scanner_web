import { NextResponse } from "next/server";
import { authenticated, AuthenticationError } from "@/lib/auth";
import { dispatchDeepScan } from "@/lib/deepScan";
import { serviceDb } from "@/lib/supabase";
import { serverDb } from "@/lib/supabaseServer";
import { scanProgressColumns, scanProgressPayload } from "@/lib/scanProgress";
import { cloudflareGuestTrialStatus, cloudflarePrivateAvailable, cloudflareScanProgress, getCloudflareGuestJob, guestTrialToken } from "@/lib/cloudflareDeepScan";
import { privateDb } from "@/lib/cloudflarePrivate";
import { getSupabaseGuestJob, supabaseGuestTrialStatus } from "@/lib/supabaseGuestTrial";
import { classifyD1ScanQueueError, isD1ProviderError, scanQueueFailureResponse } from "@/lib/d1ScanQueueError";
import { freshScanGenerationRequested, FreshScanGenerationUnavailableError, scanGenerationUnavailableResponse } from "@/lib/scanGenerationState";

export const dynamic = "force-dynamic";

async function cloudflareAuthenticatedUser(request: Request) {
  try {
    return (await authenticated(request)).user;
  } catch (error) {
    if (freshScanGenerationRequested() && !(error instanceof AuthenticationError)) throw error;
    return null;
  }
}

// A queued/running job only becomes terminal when the signed worker callback
// lands. When that callback is lost the job would otherwise poll forever, so
// the poller reconciles past-deadline jobs itself: the RPC only touches rows
// with an expired lease or a queued job older than the grace window, making the
// watching UI its own backstop even if no GitHub worker ever fires.
const QUEUE_GRACE_MINUTES = 20;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    if (cloudflarePrivateAvailable()) {
      // Validate generation topology before auth can be mistaken for a guest
      // or any fallback provider can interpret the request.
      if (freshScanGenerationRequested()) privateDb();
      const user = await cloudflareAuthenticatedUser(request);
      if (!user) {
        const guestJob = await getCloudflareGuestJob(id, guestTrialToken(request));
        if (!guestJob) return NextResponse.json({ error: "This trial scan is unavailable. Sign in to view scans saved to a workspace." }, { status: 401 });
        const trial = await cloudflareGuestTrialStatus(request);
        return NextResponse.json({ ...(await cloudflareScanProgress(guestJob)), guest_trial_available: trial.available, guest_trial_remaining: trial.remaining, guest_trial_limit: trial.limit, guest_trial_window_days: trial.window_days });
      }
      const db = privateDb();
      const subscription = await db.prepare("SELECT job_id FROM app_scan_job_subscribers WHERE job_id=? AND user_id=?").bind(id, user.id).first<Record<string, unknown>>();
      if (!subscription) return NextResponse.json({ error: "Scan job not found." }, { status: 404 });
      const job = await db.prepare("SELECT * FROM app_scan_jobs WHERE id=?").bind(id).first<Record<string, unknown>>();
      if (!job) return NextResponse.json({ error: "Scan job not found." }, { status: 404 });
      return NextResponse.json(await cloudflareScanProgress(job));
    }
    const db=await serverDb(); const {data:{user}}=await db.auth.getUser();
    const service = serviceDb();
    if (!user) {
      const guestJob = await getSupabaseGuestJob(id, request);
      if (!guestJob) return NextResponse.json({ error: "This trial scan is unavailable. Sign in to view scans saved to a workspace." }, { status: 401 });
      if (guestJob.status === "queued" && !guestJob.github_run_id) {
        await dispatchDeepScan(String(guestJob.id), 120).catch(() => false);
      }
      if (isStale(guestJob)) {
        const reconciled = await service.rpc("reconcile_stale_deep_scans", { p_queue_grace_minutes: QUEUE_GRACE_MINUTES });
        if (!reconciled.error) {
          const refreshed = await service.from("scan_jobs").select(scanProgressColumns).eq("id", id).maybeSingle();
          if (!refreshed.error && refreshed.data) {
            const trial = await supabaseGuestTrialStatus(request);
            return NextResponse.json({ ...(await scanProgressPayload(service, refreshed.data)), guest_trial_available: trial.available, guest_trial_remaining: trial.remaining, guest_trial_limit: trial.limit, guest_trial_window_days: trial.window_days });
          }
        }
      }
      const trial = await supabaseGuestTrialStatus(request);
      return NextResponse.json({ ...(await scanProgressPayload(service, guestJob)), guest_trial_available: trial.available, guest_trial_remaining: trial.remaining, guest_trial_limit: trial.limit, guest_trial_window_days: trial.window_days });
    }
    const subscription = await service.from("scan_job_subscribers").select("job_id").eq("job_id", id).eq("user_id", user.id).maybeSingle();
    if (subscription.error) throw subscription.error;
    if (!subscription.data) return NextResponse.json({ error: "Scan job not found." }, { status: 404 });

    const { data, error } = await service.from("scan_jobs").select(scanProgressColumns).eq("id", id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Scan job not found." }, { status: 404 });

    if (data.status === "queued" && !data.github_run_id) {
      // GitHub can acknowledge a workflow dispatch without starting it. Polling
      // provides a bounded, atomic wake-up path rather than waiting for the
      // delayed schedule or incorrectly declaring that no runner exists.
      await dispatchDeepScan(String(data.id), 120).catch(() => false);
    }

    if (isStale(data)) {
      const reconciled = await service.rpc("reconcile_stale_deep_scans", { p_queue_grace_minutes: QUEUE_GRACE_MINUTES });
      if (!reconciled.error) {
        const refreshed = await service.from("scan_jobs").select(scanProgressColumns).eq("id", id).maybeSingle();
        if (!refreshed.error && refreshed.data) return NextResponse.json(await scanProgressPayload(service, refreshed.data));
      }
    }
    return NextResponse.json(await scanProgressPayload(service, data));
  } catch (error) {
    if (error instanceof FreshScanGenerationUnavailableError) return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
    if (isD1ProviderError(error)) {
      const failure = scanQueueFailureResponse(classifyD1ScanQueueError(error));
      return NextResponse.json(failure.body, { status: failure.status, headers: failure.headers });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "Scan lookup failed." }, { status: 502 });
  }
}

function isStale(job: Record<string, unknown>): boolean {
  const status = String(job.status);
  const now = Date.now();
  if (status === "running") {
    const lease = job.lease_expires_at ? new Date(String(job.lease_expires_at)).getTime() : NaN;
    return Number.isFinite(lease) && lease < now;
  }
  if (status === "queued") {
    const created = job.created_at ? new Date(String(job.created_at)).getTime() : NaN;
    return Number.isFinite(created) && now - created > QUEUE_GRACE_MINUTES * 60_000;
  }
  return false;
}

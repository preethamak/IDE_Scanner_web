"use client";
import { useEffect, useState } from "react";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, FileWarning, LoaderCircle, ScanSearch } from "lucide-react";
import Link from "next/link";
import { trackProductEvent } from "@/lib/analyticsEvents";
import { extensionPageModel } from "@/lib/extensionPageModel";
import { browserAuthHeaders } from "@/lib/browserAuth";
import { browserDb } from "@/lib/supabase";

type ScanState =
  | "idle"
  | "loading"
  | "queued"
  | "running"
  | "complete"
  | "incomplete"
  | "error";
type Health = {
  accepting_requests?: boolean;
  status?: "ready" | "runner_delayed" | "configuration_unavailable" | "storage_unavailable";
};
type ExistingJob = {
  auth_required?: boolean;
  guest_trial_available?: boolean;
  guest_trial_remaining?: number;
  guest_trial_limit?: number;
  report_url?: string;
  status?: string;
  id?: string;
  error?: string;
  dispatch?: string;
} | null;

function isTypedStoragePause(status: number, code: unknown): boolean {
  return (status === 507 && code === "scan_storage_capacity_exceeded")
    || (status === 429 && (code === "daily_read_quota" || code === "daily_write_quota"));
}

async function fetchDeepScanHealth(): Promise<Health> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch("/api/deep-scans/health", {
      cache: "no-store",
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => null)) as Health | null;
    if (
      !body ||
      !["ready", "runner_delayed", "configuration_unavailable", "storage_unavailable"].includes(
        String(body.status),
      )
    )
      throw new Error("Invalid Deep Scan health response.");
    if (!response.ok && body.status !== "configuration_unavailable" && body.status !== "storage_unavailable")
      throw new Error(`Request failed with ${response.status}`);
    return body;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function fetchExistingJob(
  extensionId: string,
  version: string,
  headers: Record<string, string>,
): Promise<ExistingJob> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(
      `/api/deep-scans?extension_id=${encodeURIComponent(extensionId)}&version=${encodeURIComponent(version)}`,
      { cache: "no-store", headers, signal: controller.signal },
    );
    if (response.status === 204) return null;
    if (response.status === 401) return { auth_required: true };
    if (!response.ok) return null;
    return (await response.json()) as ExistingJob;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

type DeepScanButtonProps = {
  extensionId: string;
  version: string;
  showReportLink?: boolean;
  scanSupported?: boolean;
  scanSupportReason?: string;
};

export default function DeepScanButton(props: DeepScanButtonProps) {
  // The profile route can refresh to a newer release without remounting its
  // client subtree. Job, paused progress and report state belong to one release.
  return <DeepScanControl key={JSON.stringify([props.extensionId, props.version])} {...props} />;
}

function DeepScanControl({
  extensionId,
  version,
  showReportLink = true,
  scanSupported,
  scanSupportReason,
}: DeepScanButtonProps) {
  const db = useMemo(() => browserDb(), []);
  const router = useRouter();
  const [state, setState] = useState<ScanState>("idle");
  const [health, setHealth] = useState<
    | "checking"
    | "ready"
    | "runner_delayed"
    | "configuration_unavailable"
    | "storage_unavailable"
    | "network_unavailable"
  >("checking");
  const [message, setMessage] = useState("");
  const [jobId, setJobId] = useState("");
  const [progressPaused, setProgressPaused] = useState(false);
  const [reportUrl, setReportUrl] = useState("");
  const [signedOut, setSignedOut] = useState(false);
  const [guestTrialAvailable, setGuestTrialAvailable] = useState(false);
  const [guestTrialRemaining, setGuestTrialRemaining] = useState(0);
  const [guestTrialExhausted, setGuestTrialExhausted] = useState(false);
  const unsupported = scanSupported === false;

  useEffect(() => {
    if (unsupported) return;
    let active = true;
    void browserAuthHeaders(db).then((headers) => Promise.allSettled([
      fetchDeepScanHealth(),
      fetchExistingJob(extensionId, version, headers),
    ])).then(([healthResult, jobResult]) => {
      if (!active) return;
      if (healthResult.status === "fulfilled") {
        const runner = healthResult.value;
        setHealth(
          runner.status === "storage_unavailable"
            ? "storage_unavailable"
            : runner.accepting_requests
              ? runner.status === "runner_delayed"
                ? "runner_delayed"
                : "ready"
              : "configuration_unavailable",
        );
      } else {
        setHealth("network_unavailable");
      }
      const job = jobResult.status === "fulfilled" ? jobResult.value : null;
      if (typeof job?.guest_trial_remaining === "number") {
        const remaining = Number(job.guest_trial_remaining);
        setGuestTrialRemaining(remaining);
        setGuestTrialAvailable(
          job.guest_trial_available !== false && remaining > 0,
        );
        setGuestTrialExhausted(remaining === 0);
      }
      if (job?.auth_required) {
        setSignedOut(true);
      } else if (job?.guest_trial_available) {
        setSignedOut(false);
        setGuestTrialAvailable(true);
        setGuestTrialRemaining(Number(job.guest_trial_remaining || 0));
      }
      if (job?.auth_required) setSignedOut(true);
      else if (job?.report_url) {
        const terminal =
          job.status === "incomplete" ? "incomplete" : "complete";
        setReportUrl(String(job.report_url));
        setState(terminal);
        setMessage(
          showReportLink
            ? terminal === "complete"
              ? "Completed Deep Scan is available for this exact release."
              : "The Deep Scan is incomplete. Review missing coverage before making a trust decision."
            : "",
        );
      } else if (job?.status === "queued" || job?.status === "running") {
        const nextState: ScanState = job.status;
        setJobId(String(job.id || ""));
        setState(nextState);
        setMessage(
          nextState === "queued"
            ? "Scan job queued. Runner progress is not yet verified."
            : "The runner reports this scan as running.",
        );
      } else if (job?.status === "failed") {
        setState("error");
        setMessage(
          job.error ||
            "The previous Deep Scan failed. Retry when the runner is available.",
        );
      }
    });
    return () => {
      active = false;
    };
  }, [db, extensionId, version, showReportLink, unsupported]);

  useEffect(() => {
    if (!jobId || progressPaused) return;
    const startedAt = Date.now();
    let requestInFlight = false;
    let consecutiveFailures = 0;
    const timer = window.setInterval(async () => {
      if (requestInFlight || document.visibilityState === "hidden") return;
      requestInFlight = true;
      let response: Response;
      let body: {
        status?: string;
        report_url?: string;
        error?: string;
        guest_trial_remaining?: number;
        guest_trial_available?: boolean;
        code?: string;
      };
      try {
        const headers = await browserAuthHeaders(db);
        response = await fetch(`/api/deep-scans/${jobId}`, { cache: "no-store", headers });
        body = await response.json().catch(() => ({}));
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          setMessage(
            "Progress updates are temporarily offline. Current scan progress cannot be verified.",
          );
        }
        requestInFlight = false;
        return;
      }
      requestInFlight = false;
      if (response.status === 401) {
        setSignedOut(true);
        setState("idle");
        setMessage(
          "Your session expired. Sign in again to continue following this scan.",
        );
        window.clearInterval(timer);
        return;
      }
      if (isTypedStoragePause(response.status, body.code)) {
        window.clearInterval(timer);
        setProgressPaused(true);
        setHealth("storage_unavailable");
        setMessage(response.status === 507
          ? "Scan storage is at capacity. Automatic progress checks are paused; current scan status is unverified. Refresh after storage is restored."
          : `The scan queue has reached its daily database ${body.code === "daily_read_quota" ? "read" : "write"} limit. Automatic progress checks are paused; current scan status is unverified. Refresh after the limit resets.`);
        return;
      }
      if (typeof body.guest_trial_remaining === "number") {
        setGuestTrialRemaining(body.guest_trial_remaining);
        setGuestTrialAvailable(
          body.guest_trial_available !== false && body.guest_trial_remaining > 0,
        );
        if (body.guest_trial_remaining === 0) {
          setGuestTrialExhausted(true);
          setSignedOut(true);
        }
      }
      if ([429, 502, 503, 504].includes(response.status)) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3)
          setMessage(
            "The analysis service is delayed. Current scan progress cannot be verified.",
          );
        return;
      }
      if (!response.ok) {
        setState("error");
        setMessage(body.error || "Scan progress is unavailable.");
        window.clearInterval(timer);
        return;
      }
      consecutiveFailures = 0;
      if (["complete", "incomplete"].includes(String(body.status))) {
        const terminal =
          body.status === "incomplete" ? "incomplete" : "complete";
        const nextReportUrl = String(
          body.report_url ||
            extensionPageModel(extensionId, version, null).reportHref,
        );
        setState(terminal);
        setReportUrl(nextReportUrl);
        setMessage(
          terminal === "complete"
            ? "Deep Scan complete. Your Analysis Report is ready."
            : "Deep Scan is incomplete. Review the missing checks before making a trust decision.",
        );
        window.clearInterval(timer);
        if (showReportLink) {
          router.push(nextReportUrl);
        } else {
          router.refresh();
        }
      } else if (body.status === "failed") {
        setState("error");
        setMessage(
          body.error || "Deep Scan failed. Retry when the runner is available.",
        );
        window.clearInterval(timer);
      } else if (body.status === "queued" || body.status === "running") {
        const nextState = body.status;
        setState(nextState);
        // Only the last confirmed status is known. Waiting does not guarantee
        // a runner starts or a terminal result arrives.
        const waited = Date.now() - startedAt;
        if (waited > 120_000)
          setMessage(
            nextState === "running"
              ? "Still analyzing the exact artifact — larger extensions take a few minutes."
              : "Waiting for an available runner. Scan completion is not yet verified.",
          );
        else
          setMessage(
            nextState === "running"
              ? "The runner reports this scan as running."
              : "Scan job queued. Runner progress is not yet verified.",
          );
      } else {
        setMessage("The analysis service returned no recognized scan status. Current progress cannot be verified.");
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [db, jobId, router, extensionId, version, showReportLink, progressPaused]);

  async function queue() {
    if (unsupported) return;
    if (signedOut && !guestTrialAvailable && guestTrialExhausted) {
      trackProductEvent({
        name: "workspace_signup_started",
        source_route: window.location.pathname,
        entry_point: "deep_scan",
      });
      const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      router.push(`/account?next=${encodeURIComponent(next)}`);
      return;
    }
    if (!["ready", "runner_delayed", "network_unavailable"].includes(health))
      return;
    const force = state === "complete" || state === "incomplete";
    setState("loading");
    setMessage("");
    let response: Response;
    let body: {
      error?: string;
      code?: string;
      status?: string;
      report_url?: string;
      id?: string;
      trial_remaining?: number;
      dispatch?: string;
    };
    try {
      const headers = await browserAuthHeaders(db);
      response = await fetch("/api/deep-scans", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ extension_id: extensionId, version, force }),
      });
      body = await response.json().catch(() => ({}));
    } catch {
      setState("error");
      setMessage(
        "Deep Scan could not reach the analysis service. Check your connection and try again.",
      );
      return;
    }
    if (response.status === 401) {
      trackProductEvent({
        name: "workspace_signup_started",
        source_route: window.location.pathname,
        entry_point: "deep_scan",
      });
      const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      router.push(`/account?next=${encodeURIComponent(next)}`);
      return;
    }
    if (!response.ok) {
      if (body.code === "guest_trial_exhausted") {
        setSignedOut(true);
        setGuestTrialAvailable(false);
        setGuestTrialRemaining(0);
        setGuestTrialExhausted(true);
      }
      if (isTypedStoragePause(response.status, body.code)) {
        setHealth("storage_unavailable");
      }
      setState("error");
      setMessage(body.error || "Deep Scan is temporarily unavailable.");
      return;
    }
    if (typeof body.trial_remaining === "number") {
      setGuestTrialRemaining(body.trial_remaining);
      setGuestTrialAvailable(body.trial_remaining > 0);
      if (body.trial_remaining === 0) {
        setGuestTrialExhausted(true);
        setSignedOut(true);
      }
    }
    if (body.status === "complete") {
      setState("complete");
      setReportUrl(
        String(
          body.report_url ||
            extensionPageModel(extensionId, version, null).reportHref,
        ),
      );
      setMessage("A completed Deep Scan already exists for this version.");
      router.refresh();
      return;
    }
    if (!body.id || !["queued", "running"].includes(String(body.status))) {
      setState("error");
      setMessage(
        "The analysis service replied without a trackable job. Acceptance could not be verified.",
      );
      return;
    }
    trackProductEvent({ name: "deep_scan_requested", source_route: window.location.pathname });
    setJobId(String(body.id));
    setState(body.status === "running" ? "running" : "queued");
    setMessage(
      body.status === "running"
        ? "The runner reports this scan as running."
        : "Scan job queued. Runner progress is not yet verified.",
    );
  }

  if (unsupported) {
    return (
      <div
        className={`deepScanAction deepScanUnsupported${showReportLink ? " deepScanActionWithReport" : ""}`}
        data-testid="deep-scan-unsupported"
      >
        <section className="scanCapabilityCard" role="status">
          <div className="scanCapabilityEyebrow">
            <FileWarning size={16} />
            Deep Scan unavailable
          </div>
          <strong>VS Code package manifest missing</strong>
          <p>
            {scanSupportReason ||
              "This Marketplace package is not published as a VS Code-compatible extension, so GuardRails cannot analyze it."}
          </p>
          <Link href="/extensions" className="scanCapabilityLink">
            Browse compatible extensions <ArrowRight size={14} />
          </Link>
        </section>
      </div>
    );
  }

  const unavailable = health === "configuration_unavailable";
  const storageUnavailable = health === "storage_unavailable";
  const accountAction = signedOut && !guestTrialAvailable && guestTrialExhausted;
  return (
    <div
      className={
        showReportLink
          ? "deepScanAction deepScanActionWithReport"
          : "deepScanAction"
      }
    >
      <button
        className="button buttonDark"
        onClick={queue}
        disabled={
          (storageUnavailable && !accountAction) ||
          (!signedOut &&
            !["ready", "runner_delayed", "network_unavailable"].includes(
              health,
            )) ||
          ["loading", "queued", "running"].includes(state)
        }
      >
        {state === "loading" ? (
          <>
            <LoaderCircle className="spin" size={16} /> Queueing
          </>
        ) : progressPaused && (state === "queued" || state === "running") ? (
          `Progress paused (last status: ${state})`
        ) : state === "queued" ? (
          "Queued"
        ) : state === "running" ? (
          <>
            <LoaderCircle className="spin" size={16} /> Analyzing
          </>
        ) : storageUnavailable && !accountAction ? (
          "Deep Scan storage unavailable"
        ) : guestTrialAvailable && !signedOut ? (
          <>
            Try {guestTrialRemaining || 5} free scan{guestTrialRemaining === 1 ? "" : "s"} <ScanSearch size={16} />
          </>
        ) : signedOut && !guestTrialAvailable ? (
          <>
            {guestTrialExhausted
              ? "Create free workspace to continue"
              : "Try 5 free scans"} <ScanSearch size={16} />
          </>
        ) : health === "checking" ? (
          <>
            <LoaderCircle className="spin" size={16} /> Checking availability
          </>
        ) : unavailable ? (
          "Deep Scan unavailable"
        ) : ["complete", "incomplete"].includes(state) ? (
          <>
            Run a new scan <ScanSearch size={16} />
          </>
        ) : (
          <>
            Deep Scan <ScanSearch size={16} />
          </>
        )}
      </button>
      {guestTrialAvailable && !signedOut && !storageUnavailable ? (
        <span className="actionNotice" role="status">
          {guestTrialRemaining || 5} free scan{guestTrialRemaining === 1 ? "" : "s"} without sign-in. Sign in to save history and monitor releases.
        </span>
      ) : null}
      {showReportLink && reportUrl ? (
        <Link className="deepScanReportLink" href={reportUrl}>
          Open Analysis Report
        </Link>
      ) : null}
      {storageUnavailable ? (
        <span className="actionError" role="status">
          {(progressPaused || state === "error") && message
            ? message
            : "Scan storage is temporarily unavailable. New scans are paused and progress may be delayed."}
        </span>
      ) : !signedOut &&
        (health === "configuration_unavailable" ? (
          <span className="actionError" role="status">
            Deep Scan is temporarily unavailable. No scan job was created.
          </span>
        ) : health === "network_unavailable" && !message ? (
          <span className="actionNotice" role="status">
            Availability could not be checked. You can try a Deep Scan, but acceptance is not verified.
          </span>
        ) : message ? (
          <span
            className={state === "error" ? "actionError" : "actionNotice"}
            role="status"
          >
            {message}
          </span>
        ) : null)}
    </div>
  );
}

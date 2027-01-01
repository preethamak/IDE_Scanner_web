import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { NextResponse } from "next/server";
import { isTransientScanCallbackError } from "@/lib/scanCallbackError";
import { classifyD1ScanQueueError, isD1ProviderError, scanQueueFailureResponse } from "@/lib/d1ScanQueueError";
import { incompleteArtifactReason, ingestScanBundle } from "@/lib/scanIngest";
import { serviceDb } from "@/lib/supabase";
import { cloudflarePrivateAvailable, failCloudflareScan, freshCallbackAdmission, saveCloudflareScanResult } from "@/lib/cloudflareDeepScan";
import { runtimeEnv } from "@/lib/runtimeEnv";
import { privateDb } from "@/lib/cloudflarePrivate";
import { freshScanGenerationId, freshScanGenerationRequested, freshScanRequestOriginMatches, FreshScanGenerationUnavailableError, scanGenerationUnavailableResponse, scanGenerationMismatchResponse } from "@/lib/scanGenerationState";
import { attemptMismatchResponse, FreshScanAttemptMismatchError, FreshScanAttemptStorageError, parseScanAttempt, parseFreshProviderRequest, type FreshCallbackFence } from "@/lib/scanAttemptFence";
import { reconcileBatchJob } from "@/lib/multiScan/callbacks";
import { startBatchAdmission } from "@/lib/multiScan/admission";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX_CALLBACK_BYTES = 10 * 1024 * 1024;
const MAX_DECODED_BYTES = 50 * 1024 * 1024;

// A storage-capacity failure is not a report validation failure. Use the
// same explicit D1 classifier as claim/enqueue, but identify the callback
// state for the operator. Never serialize provider SQL/details or claim that
// a report was rejected just because durable storage could not accept it.
type CallbackCompletion = "result_saved" | "processing_completed";
function callbackD1StorageFailure(error: unknown, completion?: CallbackCompletion): NextResponse | null {
  if (!isD1ProviderError(error)) return null;
  const failure = classifyD1ScanQueueError(error);
  const response = scanQueueFailureResponse(failure);
  const prefix = completion === "result_saved" ? "Scan result was saved or already existed; "
    : completion === "processing_completed" ? "Scan callback processing completed; " : "";
  if (failure === "unclassified") {
    // Explicit provider provenance but no verified capacity/quota class:
    // preserve the callback, return a retryable sanitized 503, never invent a
    // reset time or terminalize an artifact from provider error details.
    const message = completion
      ? prefix + "batch reconciliation is temporarily unavailable. Retry this callback."
      : "Scan result storage is temporarily unavailable. Retry this callback.";
    return NextResponse.json({ ...response.body, error: message, ...(completion ? { callback_state: completion } : {}) },
      { status: 503, headers: { ...response.headers, "Retry-After": "2" } });
  }
  const message = completion
    ? prefix + (failure === "storage_capacity"
      ? "batch reconciliation requires storage capacity recovery. Preserve the callback for replay."
      : "batch reconciliation is blocked by the D1 daily limit until reset. Preserve the callback for replay.")
    : failure === "storage_capacity"
      ? "Scan result storage is at capacity; operator intervention is required. Preserve the callback for replay."
      : "Scan result storage is paused until the D1 daily limit resets; preserve the callback for replay.";
  return NextResponse.json({ ...response.body, error: message, ...(completion ? { callback_state: completion } : {}) }, { status: response.status, headers: response.headers });
}

async function finishBatch(jobId: string, response: NextResponse, completion: CallbackCompletion = "processing_completed") {
  if (runtimeEnv("MULTI_SCAN_ENABLED") !== "true") return response;
  try {
    const db = privateDb();
    if (await reconcileBatchJob(db, jobId)) await startBatchAdmission(db);
    return response;
  } catch (error) {
    // Callback processing returned before reconciliation. A successful
    // save is durable (including an existing idempotent result), whereas
    // failure processing can be a no-op. Do not imply every state/event
    // was committed. Explicit capacity needs operator recovery, not replay
    // loops or terminal rejection of an already saved result.
    const storageFailure = callbackD1StorageFailure(error, completion);
    if (storageFailure) return storageFailure;
    return NextResponse.json({ error: "Batch update is temporarily unavailable." },
      { status: 503, headers: { "Retry-After": "2" } });
  }
}

export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_CALLBACK_BYTES) return NextResponse.json({ error: "Scan callback payload is too large." }, { status: 413 });
  let body: Buffer;
  try {
    body = await readBoundedBody(request, MAX_CALLBACK_BYTES);
  } catch {
    return NextResponse.json({ error: "Scan callback payload is too large." }, { status: 413 });
  }
  const secret = runtimeEnv("SCAN_CALLBACK_SECRET");
  const supplied = request.headers.get("x-ide-scanner-signature") || "";
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return NextResponse.json({ error: "Invalid scan callback signature." }, { status: 401 });
  let receiptId = "";
  let callbackJobId = "";
  let cloudflareCallback = false;
  let freshAdmissionPending = false;
  let fence: FreshCallbackFence | undefined;
  try {
    const encoding = request.headers.get("content-encoding");
    if (encoding && encoding !== "identity" && encoding !== "gzip") {
      return NextResponse.json({ error: "Unsupported scan callback content encoding." }, { status: 415 });
    }
    let decoded: string;
    try {
      decoded = encoding === "gzip"
        ? gunzipSync(body, { maxOutputLength: MAX_DECODED_BYTES }).toString("utf8")
        : body.toString("utf8");
    } catch (error) {
      if (isOversizedDecodedPayload(error)) {
        return NextResponse.json({ error: "Decoded scan callback payload is too large." }, { status: 413 });
      }
      return NextResponse.json({ error: "Scan callback compression is invalid." }, { status: 400 });
    }
    if (Buffer.byteLength(decoded) > MAX_DECODED_BYTES) return NextResponse.json({ error: "Decoded scan callback payload is too large." }, { status: 413 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(decoded);
    } catch {
      return NextResponse.json({ error: "Scan callback payload is not valid JSON." }, { status: 400 });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Scan callback payload must be an object." }, { status: 400 });
    }
    const payload = parsed as { job_id?: unknown; bundle?: unknown; error?: unknown; prepared_report_objects?: unknown; scan_generation?: unknown; scan_attempt?: unknown; provider_request?: unknown };
    if (typeof payload.job_id !== "string" || !payload.job_id) return NextResponse.json({ error: "job_id is required." }, { status: 400 });
    if (payload.error !== undefined && typeof payload.error !== "string") {
      return NextResponse.json({ error: "error must be a string." }, { status: 400 });
    }
    if (payload.error === undefined && (!payload.bundle || typeof payload.bundle !== "object" || Array.isArray(payload.bundle))) {
      return NextResponse.json({ error: "bundle is required for a completed scan." }, { status: 400 });
    }
    // A generation-aware runner must not accidentally claim/write on an old
    // endpoint. Legacy callers omit this field; any explicit value is rejected.
    if (!freshScanGenerationRequested() && Object.hasOwn(payload, "scan_generation"))
      return NextResponse.json(scanGenerationMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
    if (!freshScanGenerationRequested() && (Object.hasOwn(payload, "scan_attempt") || Object.hasOwn(payload, "provider_request")))
      return NextResponse.json(attemptMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
    callbackJobId = payload.job_id;
    cloudflareCallback = cloudflarePrivateAvailable();
    if (cloudflareCallback) {
      const generation = freshScanGenerationId();
      if (generation) {
        freshAdmissionPending = true;
        const db = privateDb();
        // This field is inside the already authenticated callback bytes.
        // A previous generation cannot conclude a fresh writer's job.
        if (!freshScanRequestOriginMatches(request) || payload.scan_generation !== generation) return NextResponse.json(scanGenerationMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
        const attempt = parseScanAttempt(payload.scan_attempt);
        if (!attempt || payload.prepared_report_objects !== undefined) return NextResponse.json(attemptMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
        const failure = payload.error !== undefined;
        const providerRequest = failure ? null : parseFreshProviderRequest(payload.provider_request);
        if ((!failure && !providerRequest) || (failure && (Object.hasOwn(payload, "provider_request") || Object.hasOwn(payload, "bundle"))))
          return NextResponse.json(attemptMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
        fence = { attempt, bodySha256: createHash("sha256").update(body).digest("hex"), ...(providerRequest ? { providerRequest } : {}) };
        // Current generation is authoritative. The pre-read is only an
        // admission check; each terminal mutation rechecks the attempt inside
        // its atomic D1 transaction.
        const state = await freshCallbackAdmission(db, payload.job_id, fence, payload.error !== undefined);
        if (state.status === "absent") return NextResponse.json({ error: "The scan job was not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
        if (state.status === "unclaimed") return NextResponse.json({ error: "The scan job is not claimed by the current generation.", code: "scan_job_not_claimed" }, { status: 409, headers: { "Cache-Control": "no-store" } });
        // The signed request proves only the requested target. Neither the
        // scanner's self-assertion nor its digest is independent acquisition
        // provenance. No fresh success can enter public-eligible report storage.
        if (!failure) throw new FreshScanGenerationUnavailableError();
        if (state.status === "failed") return NextResponse.json({ status: "failed" });
        if (state.status === "complete") return NextResponse.json({ scan_id: state.scanId });
        freshAdmissionPending = false;
      }
      if (payload.error !== undefined) {
        if (fence) {
          await failCloudflareScan(payload.job_id, String(payload.error), fence);
          return NextResponse.json({ status: "failed" });
        }
        await failCloudflareScan(payload.job_id, String(payload.error));
        return finishBatch(payload.job_id, NextResponse.json({ status: "failed" }));
      }
      const scanId = fence
        ? await saveCloudflareScanResult(payload.job_id, payload.bundle as Record<string, unknown>, undefined, fence)
        : payload.prepared_report_objects === undefined
          ? await saveCloudflareScanResult(payload.job_id, payload.bundle as Record<string, unknown>)
          : await saveCloudflareScanResult(payload.job_id, payload.bundle as Record<string, unknown>, payload.prepared_report_objects);
      if (fence) return NextResponse.json({ scan_id: scanId });
      return finishBatch(payload.job_id, NextResponse.json({ scan_id: scanId }), "result_saved");
    }
    const db = serviceDb();
    const job = await db.from("scan_jobs").select("id,extension_id,version").eq("id", payload.job_id).maybeSingle();
    if (job.error) throw job.error;
    if (!job.data) return NextResponse.json({ error: "Scan job was not found." }, { status: 404 });
    const receipt = await db.rpc("begin_scan_callback", {
      p_job_id: payload.job_id,
      p_payload_sha256: createHash("sha256").update(body).digest("hex"),
    });
    if (receipt.error) throw receipt.error;
    receiptId = typeof receipt.data === "string" ? receipt.data : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(receiptId)) {
      throw new Error("Callback receipt did not return a valid identity.");
    }
    if (payload.error !== undefined) {
      const finalized = await db.rpc("finish_scan_callback", {
        p_job_id: payload.job_id,
        p_receipt_id: receiptId,
        p_result: "worker_failed",
        p_error: payload.error,
      });
      if (finalized.error) throw finalized.error;
      return NextResponse.json({ status: "failed" });
    }
    const bundle = payload.bundle as Record<string, unknown>;
    const acquisitionFailure = incompleteArtifactReason(bundle);
    if (acquisitionFailure) {
      const finalized = await db.rpc("finish_scan_callback", {
        p_job_id: payload.job_id,
        p_receipt_id: receiptId,
        p_result: "artifact_incomplete",
        p_error: acquisitionFailure,
      });
      if (finalized.error) throw finalized.error;
      return NextResponse.json({ status: "incomplete", reason: acquisitionFailure });
    }
    const scanId = await ingestScanBundle(payload.job_id, bundle, receiptId);
    return NextResponse.json({ scan_id: scanId });
  } catch (error) {
    if (error instanceof FreshScanAttemptMismatchError) return NextResponse.json(attemptMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
    if (error instanceof FreshScanGenerationUnavailableError) return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
    if (cloudflareCallback) {
      // Classify before transient/semantic handling: a failed D1 storage write
      // must not cause failCloudflareScan or leak raw provider error details.
      const storageFailure = callbackD1StorageFailure(error);
      if (storageFailure) return storageFailure;
      if (error instanceof FreshScanAttemptStorageError) return NextResponse.json({ error: "The scan attempt transaction is temporarily unavailable. Retry this callback." }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "2" } });
      if (freshAdmissionPending) return NextResponse.json(scanGenerationUnavailableResponse(), { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (isTransientScanCallbackError(error)) {
      return NextResponse.json(
        { error: "Scan result storage is temporarily unavailable. Retry this callback." },
        { status: 503, headers: { "Retry-After": "2" } },
      );
    }
    const detail = error instanceof Error ? error.message : typeof error === "object" && error ? JSON.stringify(error) : "Scan ingestion failed.";
    if (cloudflareCallback && callbackJobId) {
      try {
        if (fence) await failCloudflareScan(callbackJobId, detail, fence);
        else await failCloudflareScan(callbackJobId, detail);
      } catch (recordError) {
        if (recordError instanceof FreshScanAttemptMismatchError) return NextResponse.json(attemptMismatchResponse(), { status: 409, headers: { "Cache-Control": "no-store" } });
        const storageFailure = callbackD1StorageFailure(recordError);
        if (storageFailure) return storageFailure;
        return NextResponse.json({ error: "Scan rejection could not be recorded." }, { status: 503, headers: { "Retry-After": "2" } });
      }
      const rejected = NextResponse.json({ error: detail.slice(0, 2000) }, { status: 422 });
      return fence ? rejected : finishBatch(callbackJobId, rejected);
    }
    if (receiptId) {
      const db = serviceDb();
      const rejected = await db.rpc("finish_scan_callback", {
        p_job_id: callbackJobId,
        p_receipt_id: receiptId,
        p_result: "callback_rejected",
        p_error: detail,
      });
      if (rejected.error) return NextResponse.json({ error: "Scan ingestion and failure recording both failed." }, { status: 503 });
    }
    return NextResponse.json({ error: detail.slice(0, 2000) }, { status: 422 });
  }
}

async function readBoundedBody(request: Request, limit: number): Promise<Buffer> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new Error("payload exceeds limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, length);
}

function isOversizedDecodedPayload(error: unknown): boolean {
  return error instanceof Error
    && ("code" in error && error.code === "ERR_BUFFER_TOO_LARGE"
      || error.message.toLowerCase().includes("larger than maxoutputlength"));
}

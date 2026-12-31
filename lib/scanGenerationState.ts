import "server-only";
import { runtimeEnv } from "./runtimeEnv";

/** This is an inactive future protocol. The existing flag is default-off.
 * A configured UUID identifies a physical writer generation; never reuse it
 * when rotating the writer, and never infer it from a job/release identifier.
 * It is not a credential or proof of physical binding identity. */
export class FreshScanGenerationUnavailableError extends Error {
  constructor() {
    super("The selected scan generation is unavailable.");
    this.name = "FreshScanGenerationUnavailableError";
  }
}

export function freshScanGenerationRequested(): boolean {
  return runtimeEnv("ABSCISSA_FRESH_SCAN_GENERATION") === "1";
}

export function freshScanGenerationId(): string | null {
  if (!freshScanGenerationRequested()) return null;
  const id = runtimeEnv("ABSCISSA_SCAN_GENERATION_ID");
  if (runtimeEnv("NEXT_PUBLIC_SITE_URL") !== "https://testui.abscissa.dev" || id.length !== 36 ||
      runtimeEnv("MULTI_SCAN_ENABLED") === "true" || runtimeEnv("ABSCISSA_PREPARED_REPORT_OBJECT_WRITES") === "1" ||
      runtimeEnv("ABSCISSA_REPORT_OBJECT_WRITES") === "1" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new FreshScanGenerationUnavailableError();
  return id;
}

// Trust the actual Request URL, not forwarded headers supplied by a caller.
export function freshScanRequestOriginMatches(request: Request): boolean {
  return new URL(request.url).origin === "https://testui.abscissa.dev";
}

export function scanGenerationUnavailableResponse() {
  return { error: "The scan service configuration is unavailable.", code: "configuration_unavailable" };
}

export function scanGenerationMismatchResponse() {
  return { error: "The worker request does not target the current scan generation.", code: "scan_generation_mismatch" };
}

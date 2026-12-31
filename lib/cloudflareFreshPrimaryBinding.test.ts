import { afterEach, expect, it, vi } from "vitest";
const context = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
import { privateDb } from "./cloudflarePrivate";
import { FreshScanGenerationUnavailableError } from "./scanGenerationState";

afterEach(() => { vi.unstubAllEnvs(); context.mockReset(); });
const handle = () => ({ prepare: vi.fn(), batch: vi.fn() });
const generation = "12345678-1234-4234-9234-123456789abc";

it("preserves legacy fallback before cutover but refuses it in declared fresh mode", () => {
  const primary = handle(), previous = handle(), legacy = handle(), registry = handle(), agent = handle();
  context.mockReturnValue({ env: { ABSCISSA_REGISTRY: legacy } });
  expect(privateDb()).toBe(legacy);
  vi.stubEnv("ABSCISSA_FRESH_SCAN_GENERATION", "1");
  expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
  const env = {
    ABSCISSA_FRESH_SCAN_GENERATION: "1",
    ABSCISSA_SCAN_GENERATION_ID: generation,
    NEXT_PUBLIC_SITE_URL: "https://testui.abscissa.dev",
    ABSCISSA_SCAN_DATA: primary,
    ABSCISSA_PREVIOUS_SCAN_DATA: previous,
    ABSCISSA_LEGACY_SCAN_DATA: legacy,
    ABSCISSA_REGISTRY: registry,
    ABSCISSA_AGENT_DATA: agent,
  };
  context.mockReturnValue({ env });
  expect(privateDb()).toBe(primary);
  for (const field of ["ABSCISSA_PREVIOUS_SCAN_DATA", "ABSCISSA_LEGACY_SCAN_DATA", "ABSCISSA_REGISTRY", "ABSCISSA_AGENT_DATA"]) {
    context.mockReturnValue({ env: { ...env, [field]: primary } });
    expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
    context.mockReturnValue({ env: { ...env, [field]: undefined } });
    expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
  }
  context.mockReturnValue({ env: { ...env, ABSCISSA_SCAN_GENERATION_ID: "unknown" } });
  expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
  context.mockReturnValue({ env: { ...env, NEXT_PUBLIC_SITE_URL: "https://abscissa.dev" } });
  expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
  // Local fallback flag cannot cause a silent Supabase/registry switch even
  // when there is no Cloudflare context rather than an incomplete object.
  context.mockImplementation(() => { throw new Error("No context"); });
  expect(() => privateDb()).toThrow(FreshScanGenerationUnavailableError);
});

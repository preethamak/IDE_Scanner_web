import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("lucide-react", () => ({ ArrowRight: () => null, FileWarning: () => null, LoaderCircle: () => null, ScanSearch: () => null }));
vi.mock("@/lib/analyticsEvents", () => ({ trackProductEvent: vi.fn() }));
vi.mock("@/lib/extensionPageModel", () => ({ extensionPageModel: vi.fn() }));
vi.mock("@/lib/browserAuth", () => ({ browserAuthHeaders: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ browserDb: vi.fn() }));

import DeepScanButton from "./DeepScanButton";

describe("Deep Scan release identity", () => {
  it("preserves the same keyed child (including paused progress) across same-release refresh", () => {
    const identity = { extensionId: "publisher.extension", version: "1.0.0" };
    const first = DeepScanButton(identity);
    const refreshed = DeepScanButton({ ...identity, showReportLink: false, scanSupported: true });
    expect(first.type).toBe(refreshed.type);
    expect(first.key).toBe(JSON.stringify([identity.extensionId, identity.version]));
    expect(refreshed.key).toBe(first.key);
    expect(refreshed.props).toMatchObject({ ...identity, showReportLink: false, scanSupported: true });
  });

  it("remounts release-scoped state when the profile refreshes to a different release or extension", () => {
    const first = DeepScanButton({ extensionId: "publisher.extension", version: "1.0.0" });
    const next = DeepScanButton({ extensionId: "publisher.extension", version: "1.1.0" });
    const other = DeepScanButton({ extensionId: "other.extension", version: "1.0.0" });
    expect(next.type).toBe(first.type);
    expect(next.key).not.toBe(first.key);
    expect(other.key).not.toBe(first.key);
    expect(next.props).toMatchObject({ extensionId: "publisher.extension", version: "1.1.0" });
  });

  it("does not alias identities containing delimiters", () => {
    expect(DeepScanButton({ extensionId: "publisher.ext:a", version: "b" }).key)
      .not.toBe(DeepScanButton({ extensionId: "publisher.ext", version: "a:b" }).key);
  });
});

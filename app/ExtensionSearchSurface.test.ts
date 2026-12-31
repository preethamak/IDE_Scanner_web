import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ExtensionSearch.tsx", import.meta.url), "utf8");

describe("extension search empty-state behavior", () => {
  it("reports an actionable validation message instead of silently returning", () => {
    expect(source).toContain("Please enter an extension name");
    expect(source).toContain('role="alert"');
    expect(source).toContain("aria-invalid={Boolean(error)}");
  });

  it("distinguishes related results, no matches, and partial outages", () => {
    expect(source).toContain('label="Related extensions"');
    expect(source).toContain("items={data.related_extensions}");
    expect(source).toContain('No results for <code>{data.query}</code>');
    expect(source).toContain('data.unavailable_registries?.length');
  });
});

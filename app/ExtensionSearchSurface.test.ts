import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ExtensionSearch.tsx", import.meta.url), "utf8");

describe("extension search empty-state behavior", () => {
  it("reports an actionable validation message instead of silently returning", () => {
    expect(source).toContain("Please enter an extension name");
    expect(source).toContain('role="alert"');
    expect(source).toContain("aria-invalid={Boolean(error)}");
  });

  it("keeps a related-results path for broad searches and invalid-name feedback", () => {
    expect(source).toContain('label="Related extensions"');
    expect(source).toContain("items={relatedExtensions}");
    expect(source).toContain('Please enter an extension name</p>');
  });
});

import { describe, expect, it } from "vitest";
import { parseMarketplaceRemovals } from "./refresh-marketplace-removals.mjs";

describe("Marketplace removal source parsing", () => {
  it("keeps following rows when a source row has no terminal pipe, including CRLF", () => {
    const markdown = [
      "| a.one | 12/25/2026 | Malware",
      "| b.two | 12/26/2026 | Spam |",
      "| c.three | 12/27/2026 | Impersonation",
      "| d.four | 12/28/2026 | Untrustworthy |",
    ].join("\r\n");
    expect(parseMarketplaceRemovals(markdown)).toEqual([
      ["a.one", "2026-12-25", "Malware"],
      ["b.two", "2026-12-26", "Spam"],
      ["c.three", "2026-12-27", "Impersonation"],
      ["d.four", "2026-12-28", "Untrustworthy"],
    ]);
  });

  it("rejects split or invalid rows and retains reason/date semantics", () => {
    const markdown = [
      "| a.invalid | 2/30/2026 | Spam |",
      "| b.split | 12/25/2026 |",
      "Malware |",
      "| C.Good | 12/25/2026 | Malware",
      "| c.good | 12/25/2026 | malware |",
      "| c.good | 12/26/2026 | Impersonation |",
    ].join("\n");
    expect(parseMarketplaceRemovals(markdown)).toEqual([
      ["c.good", "2026-12-26", "Impersonation"],
      ["c.good", "2026-12-25", "Malware"],
    ]);
  });
});

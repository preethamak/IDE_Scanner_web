import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sitemap from "./sitemap";
import { seoGuides } from "@/lib/seoGuides";
import type { PublicRegistrySnapshot } from "@/lib/publicRegistrySnapshot";
import { metadata as workspaceMetadata } from "./workspace/layout";
import { generateMetadata } from "./guides/[slug]/page";

describe("search discovery", () => {
  it("lists every guide exactly once and excludes the private workspace", () => {
    const entries = sitemap();
    const urls = entries.map(entry => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).not.toContain("https://abscissa.dev/workspace");
    expect(workspaceMetadata.robots).toMatchObject({ index: false });
    for (const { slug } of seoGuides) expect(urls.filter(url => url === `https://abscissa.dev/guides/${slug}`)).toHaveLength(1);
    expect(entries.every(entry => entry.lastModified === undefined)).toBe(true);
  });
  it("lists a bounded cohort of canonical profiles backed by completed public evidence", () => {
    const registry = JSON.parse(readFileSync(
      new URL("../public/registry-snapshot.json", import.meta.url),
      "utf8",
    )) as PublicRegistrySnapshot;
    expect(registry.inventory.publication?.accuracy_gate_corpus_id).toBeTruthy();
    expect(registry.inventory.publication?.accuracy_gate_corpus_version).toBeTruthy();
    expect(registry.inventory.publication?.accuracy_gate_sha256).toMatch(/^[a-f0-9]{64}$/);
    const profiles = sitemap().map(({ url }) => url).filter(url => url.startsWith("https://abscissa.dev/extensions/"));
    expect(profiles.length).toBeGreaterThan(0);
    expect(profiles.length).toBeLessThanOrEqual(12);
    expect(new Set(profiles.map(url => url.toLowerCase())).size).toBe(profiles.length);

    for (const url of profiles) {
      // Only profile routes, not version/scan URLs, private IDs or query variants.
      expect(url).toMatch(/^https:\/\/abscissa\.dev\/extensions\/[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/i);
      const id = url.slice(url.lastIndexOf("/") + 1);
      const product = registry.products[id.toLowerCase()];
      expect(product?.extension.id).toBe(id);
      expect(product?.extension.display_name.trim()).toBeTruthy();
      const hasEvidence = registry.inventory.items.some(item =>
        item.extension_id === id &&
        ["allow", "review", "block"].includes(item.decision) &&
        Boolean(item.version.trim()) &&
        !["latest", "unknown"].includes(item.version.toLowerCase()) &&
        /^[a-f0-9]{64}$/i.test(item.artifact_sha256) &&
        product?.scans.some(({ version, scan }) =>
          version === item.version &&
          scan.id === item.scan_id &&
          scan.analysis_status === "complete" &&
          scan.artifact_sha256 === item.artifact_sha256
        )
      );
      expect(hasEvidence, `${id} must have a matching completed public artifact`).toBe(true);
    }
  });

  it("gives each generated guide its own canonical and social URL", async () => {
    for (const { slug } of seoGuides) {
      const params = { slug };
      const metadata = await generateMetadata({ params: Promise.resolve(params) });
      expect(metadata.alternates?.canonical).toBe(`/guides/${params.slug}`);
      expect(metadata.openGraph?.url).toBe(`/guides/${params.slug}`);
      expect(metadata.description).toBeTruthy();
    }
    expect((await generateMetadata({ params: Promise.resolve({ slug: "missing" }) })).robots).toMatchObject({ index: false });
  });
});

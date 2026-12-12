import { normalizeMarketplaceId } from "@/lib/marketplace";
import type { DiscoveryResponse, DiscoveryResult, MarketplaceSearchResult, PublisherDiscoveryResult } from "@/lib/types";

const GENERIC_QUERY_TERMS = new Set(["code", "extension", "extensions", "for", "language", "pack", "packs", "plugin", "plugins", "support", "vs"]);

export function normalizedDiscoveryQuery(query: string): string | undefined {
  try { return normalizeMarketplaceId(query); } catch { return undefined; }
}

export function buildDiscoveryResponse(query: string, items: MarketplaceSearchResult[], source: "registry" | "registry-cache" = "registry"): DiscoveryResponse {
  const clean = query.trim();
  const normalized = normalizedDiscoveryQuery(clean);
  const needle = clean.toLocaleLowerCase();
  const terms = discoveryTerms(needle);
  const enriched: DiscoveryResult[] = items.map((item) => {
    const identity = item.extension_id.toLocaleLowerCase();
    const name = item.display_name.toLocaleLowerCase();
    const publisher = `${item.publisher} ${item.publisher_display_name}`.toLocaleLowerCase();
    const exact = normalized ? identity === normalized.toLocaleLowerCase() : compactSearchText(name) === compactSearchText(needle);
    const fields = `${name} ${identity} ${publisher} ${item.short_description.toLocaleLowerCase()}`;
    const matching = !exact && terms.length > 0 && terms.every((term) => fields.includes(term));
    const matchReason = exact ? (normalized ? "exact_identity" : "exact_name") : matching ? "matching" : "related";
    return {
      ...item,
      normalized_identity: item.extension_id,
      source: source === "registry-cache" ? "cache" : "registry",
      match_reason: matchReason,
      icon_state: item.icon_url ? "published" : "fallback",
    };
  });
  const exact_matches = enriched.filter((item) => item.match_reason === "exact_identity" || item.match_reason === "exact_name");
  const exact_match = exact_matches[0] || null;
  const matching_extensions = enriched.filter((item) => item.match_reason === "matching");
  const related_extensions = enriched.filter((item) => item.match_reason === "related" && hasRelevantTerm(item, terms));
  const visibleItems = enriched.filter((item) => item.match_reason !== "related" || hasRelevantTerm(item, terms));
  const publishers = new Map<string, PublisherDiscoveryResult>();
  for (const item of enriched) {
    const publisherMatches = item.publisher.toLocaleLowerCase() === needle
      || item.publisher_display_name.toLocaleLowerCase() === needle;
    if (!publisherMatches || item.registry === "openvsx") continue;
    const key = `${item.registry || "vs-marketplace"}:${item.publisher.toLocaleLowerCase()}`;
    const current = publishers.get(key);
    publishers.set(key, {
      publisher: item.publisher,
      display_name: item.publisher_display_name || item.publisher,
      verified: Boolean(item.publisher_verified),
      registry: item.registry || "vs-marketplace",
      matched_extensions: (current?.matched_extensions || 0) + 1,
    });
  }
  return { query: clean, normalized_query: normalized, exact_match, exact_matches, matching_extensions, related_extensions, matching_publishers: [...publishers.values()], results: visibleItems, source };
}

function compactSearchText(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function discoveryTerms(query: string): string[] {
  return query.split(/[^\p{L}\p{N}]+/u).filter((term) => term.length > 1 && !GENERIC_QUERY_TERMS.has(term));
}

function hasRelevantTerm(item: MarketplaceSearchResult, terms: string[]): boolean {
  const fields = `${item.display_name} ${item.extension_id} ${item.publisher} ${item.publisher_display_name} ${item.short_description}`.toLocaleLowerCase();
  if (!terms.length) return false;
  return terms.length <= 2
    ? terms.some((term) => fields.includes(term))
    : terms.every((term) => fields.includes(term));
}


import type { MarketplaceRegistry } from "@/lib/marketplace";
import { isConcreteVersion } from "@/lib/marketplaceVersion";

export function mergeReleaseHistory(
  registry: MarketplaceRegistry,
  live: ReadonlyArray<Record<string, unknown>>,
  persisted: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const known = new Map<string, Record<string, unknown>>();
  for (const row of persisted) {
    const version = String(row.version || "");
    if ((row.registry && row.registry !== registry) || !isConcreteVersion(version) || known.has(version)) continue;
    known.set(version, row);
  }
  const latest = live.find((row) => row.is_latest)?.version
    ?? (live.length ? live[0].version : [...known.values()].find((row) => row.is_latest)?.version);
  const merged = new Map<string, Record<string, unknown>>();
  for (const release of live) {
    const version = String(release.version || "");
    if (!isConcreteVersion(version) || merged.has(version)) continue;
    merged.set(version, {
      ...release,
      ...known.get(version),
      registry,
      published_at: release.published_at || known.get(version)?.published_at || null,
      is_latest: version === latest,
    });
  }
  for (const [version, row] of known) {
    if (!merged.has(version)) merged.set(version, { ...row, is_latest: version === latest });
  }
  return [...merged.values()];
}

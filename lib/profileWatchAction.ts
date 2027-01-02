import { isConcreteVersion } from "./marketplaceVersion";
import { monitorWorkspaceHref } from "./releaseReviewIntent";

const identity = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A profile click is navigation, never an implicit write to the first team. */
export function profileWatchAction({ extensionId, version, scanId, registry, scanRegistry, scanVersion }: {
  extensionId: string; version: string; scanId?: string; registry: string; scanRegistry?: string; scanVersion?: string;
}) {
  // Open VSX and unknown registry identities must not be reinterpreted as a
  // Marketplace watch. The general monitor page still allows explicit choice.
  if (registry !== "vs-marketplace" || !identity.test(extensionId)) {
    return { href: "/monitor", label: "Manage workspace watches" };
  }
  if (scanRegistry === "vs-marketplace" && scanVersion === version && isConcreteVersion(version) && scanId && uuid.test(scanId)) {
    return { href: monitorWorkspaceHref({ extensionId, version, scanId }), label: "Choose workspace to monitor this release" };
  }
  return { href: `/monitor?${new URLSearchParams({ extension: extensionId })}`, label: "Choose a release to watch" };
}

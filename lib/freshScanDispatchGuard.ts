/** Edge/cron code does not have OpenNext's request context. Mirror the
 * existing runtime flag resolution using the supplied Worker env first and
 * the Node-compatible process env only when that binding is absent/blank. */
export function freshScanDispatchBlocked(env: Record<string, unknown>): boolean {
  const value = env.ABSCISSA_FRESH_SCAN_GENERATION;
  const selected = typeof value === "string" && value.trim()
    ? value
    : typeof process !== "undefined" ? process.env?.ABSCISSA_FRESH_SCAN_GENERATION : undefined;
  return selected === "1";
}

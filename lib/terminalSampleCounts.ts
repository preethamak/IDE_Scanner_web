/**
 * D1 GROUP BY results are evidence, not a traffic sample until verified.
 * A successful empty result means no observations; a malformed/failed result
 * must never be interpreted as an idle service by the deployment checker.
 */
export function verifiedTerminalSampleCounts(result: unknown): Array<{ status: string; count: number }> {
  const invalid = () => new Error("Invalid D1 operational sample.");
  if (!result || typeof result !== "object" || Array.isArray(result)) throw invalid();
  const value = result as { success?: unknown; results?: unknown };
  if (value.success !== undefined && value.success !== true) throw invalid();
  if (!Array.isArray(value.results)) throw invalid();
  const seen = new Set<string>();
  let total = 0;
  return value.results.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid();
    const { status, count } = entry as { status?: unknown; count?: unknown };
    if (typeof status !== "string" || !status.trim() || status.trim() !== status || seen.has(status)) throw invalid();
    const numericCount = typeof count === "number"
      ? count
      : typeof count === "string" && /^(?:0|[1-9][0-9]*)$/.test(count)
        ? Number(count)
        : NaN;
    if (!Number.isSafeInteger(numericCount) || numericCount < 0) throw invalid();
    total += numericCount;
    if (!Number.isSafeInteger(total)) throw invalid();
    seen.add(status);
    return { status, count: numericCount };
  });
}

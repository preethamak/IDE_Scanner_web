"use client";
import { ArrowRight, CheckCircle2, LoaderCircle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserDb } from "@/lib/supabase";
import { browserAuthHeaders } from "@/lib/browserAuth";

type ReleaseEvent = { id: string; extension_id: string; baseline_version: string | null; target_version: string; state: string; error?: string | null };
type EvidenceSummary = { version: string; decision?: string | null; severity?: string | null };
type Delta = { added?: unknown[]; removed?: unknown[]; total_added?: number; total_removed?: number };
type ReleaseDetail = {
  event?: ReleaseEvent;
  comparison_available?: boolean;
  comparison_error?: string | null;
  from?: EvidenceSummary;
  to?: EvidenceSummary;
  changes?: {
    capabilities?: { added?: string[]; removed?: string[] };
    findings?: Delta;
    dependencies?: Delta;
    files?: Delta & { changed?: unknown[]; total_changed?: number };
  };
};
type DetailState =
  | { kind: "idle" }
  | { kind: "loading" | "error"; event: ReleaseEvent }
  | { kind: "ready"; event: ReleaseEvent; detail: ReleaseDetail };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function optionalText(value: unknown) {
  return value == null || typeof value === "string";
}

function isEvidenceSummary(value: unknown, version: string) {
  return isRecord(value) && value.version === version
    && optionalText(value.decision) && optionalText(value.severity);
}

function isDisplayableChanges(value: unknown) {
  if (!isRecord(value)) return false;
  const capabilities = value.capabilities;
  if (capabilities !== undefined && (!isRecord(capabilities) ||
    !["added", "removed"].every((key) => capabilities[key] === undefined
      || (Array.isArray(capabilities[key]) && capabilities[key].every((item: unknown) => typeof item === "string"))))) return false;
  for (const key of ["findings", "dependencies", "files"]) {
    const delta = value[key];
    if (delta === undefined) continue;
    if (!isRecord(delta) || !["added", "removed", "changed"].every((field) => delta[field] === undefined || Array.isArray(delta[field]))) return false;
  }
  return true;
}

function isReleaseEvent(value: unknown): value is ReleaseEvent {
  if (!isRecord(value)) return false;
  const event = value as Partial<ReleaseEvent>;
  return typeof event.id === "string" && Boolean(event.id)
    && typeof event.extension_id === "string" && Boolean(event.extension_id)
    && (event.baseline_version === null || typeof event.baseline_version === "string")
    && typeof event.target_version === "string" && Boolean(event.target_version)
    && typeof event.state === "string" && optionalText(event.error);
}

function matchesEvent(expected: ReleaseEvent, actual: unknown): actual is ReleaseEvent {
  return isReleaseEvent(actual)
    && actual.id === expected.id
    && actual.extension_id === expected.extension_id
    && actual.baseline_version === expected.baseline_version
    && actual.target_version === expected.target_version
    && actual.state === expected.state;
}

function deltaCount(total?: number, sample?: unknown[]) {
  if (typeof total === "number" && Number.isSafeInteger(total) && total >= 0
    && (!Array.isArray(sample) || total >= sample.length)) return String(total);
  return Array.isArray(sample) ? `${sample.length} shown` : "Unavailable";
}

function releaseMessage(event: ReleaseEvent) {
  if (event.state === "analysis_failed") return event.error || "Analysis failed before a comparison could be produced.";
  if (event.state === "analysis_incomplete") return "Analysis is incomplete. This release is not approved.";
  if (event.state === "comparison_ready") return "A comparison was recorded as ready. Open it to check whether its evidence is available.";
  if (!event.baseline_version) return "Analysis baseline pending. No baseline comparison is available.";
  if (event.state === "scan_queued") return "Analysis queued; comparison not yet confirmed.";
  if (event.state === "scan_running") return "Analysis in progress; comparison not yet confirmed.";
  if (event.state === "release_detected") return "New version detected. Open it to check its scan status.";
  return "Release status unconfirmed. Refresh the queue before relying on it.";
}

export default function ReleaseEventQueue({ teamId }: { teamId: string }) {
  return <TeamReleaseEventQueue key={teamId} teamId={teamId} />;
}

function TeamReleaseEventQueue({ teamId }: { teamId: string }) {
  const db = useMemo(() => browserDb(), []);
  const [events, setEvents] = useState<ReleaseEvent[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [detail, setDetail] = useState<DetailState>({ kind: "idle" });
  const queueRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    queueRequest.current?.abort();
    detailRequest.current?.abort();
    const controller = new AbortController();
    queueRequest.current = controller;
    setState("loading");
    setEvents([]);
    setDetail({ kind: "idle" });
    try {
      const headers = await browserAuthHeaders(db);
      if (controller.signal.aborted) return;
      if (!headers.Authorization) throw new Error("Session unavailable");
      const response = await fetch(`/api/teams/${encodeURIComponent(teamId)}/release-events`, { headers, cache: "no-store", signal: controller.signal });
      const body = await response.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(body?.events) || !body.events.every(isReleaseEvent)) throw new Error("Invalid release queue");
      setEvents(body.events);
      setState("ready");
    } catch {
      if (!controller.signal.aborted) setState("error");
    }
  }, [db, teamId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      window.clearTimeout(timer);
      queueRequest.current?.abort();
      detailRequest.current?.abort();
    };
  }, [load]);

  async function openDetail(event: ReleaseEvent) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetail({ kind: "loading", event });
    try {
      const headers = await browserAuthHeaders(db);
      if (controller.signal.aborted) return;
      if (!headers.Authorization) throw new Error("Session unavailable");
      const response = await fetch(`/api/teams/${encodeURIComponent(teamId)}/release-events/${encodeURIComponent(event.id)}`, { headers, cache: "no-store", signal: controller.signal });
      const body = await response.json().catch(() => ({})) as ReleaseDetail;
      if (controller.signal.aborted) return;
      if (!response.ok || !matchesEvent(event, body?.event) || !optionalText(body.comparison_error)) throw new Error("Event changed");
      if (body.comparison_available === true && (
        !event.baseline_version || !isEvidenceSummary(body.from, event.baseline_version)
        || !isEvidenceSummary(body.to, event.target_version) || !isDisplayableChanges(body.changes)
      )) throw new Error("Comparison identity changed");
      if (body.comparison_available !== true && body.comparison_available !== false) throw new Error("Comparison availability unknown");
      setDetail({ kind: "ready", event, detail: body });
    } catch {
      if (!controller.signal.aborted) setDetail({ kind: "error", event });
    }
  }

  return (
    <section className="releaseQueue" aria-label="Release-change queue">
      <header><div><span>Release-change queue</span><h3>Changes waiting for a decision</h3><p>New versions of extensions your team monitors appear here. A registry observation is not a completed analysis or approval.</p></div>
        <button type="button" className="iconButton" aria-label="Refresh release queue" onClick={() => void load()}><RefreshCw/></button>
      </header>
      {state === "loading" ? <p className="workspaceMessage" role="status"><LoaderCircle className="spin"/> Loading release changes…</p> : null}
      {state === "error" ? <p className="previewError" role="alert">The release queue could not be loaded. <button className="textAction" onClick={() => void load()}>Try again</button></p> : null}
      {state === "ready" && !events.length ? <div className="releaseQueueEmpty"><CheckCircle2/><div><strong>No recorded release changes.</strong><p>New versions detected by scheduled checks will appear here. This is not confirmation that every watched version is current.</p></div></div> : null}
      {state === "ready" ? events.map((event) => (
        <article key={event.id}>
          <span className={`releaseState ${event.state}`}>{event.state.replaceAll("_", " ")}</span>
          <div><strong>{event.extension_id}</strong><code>{event.baseline_version || "baseline pending"} → {event.target_version}</code><p>{releaseMessage(event)}</p></div>
          <div>
            <Link href={`/extensions/${encodeURIComponent(event.extension_id)}/versions/${encodeURIComponent(event.target_version)}`}>Open new version <ArrowRight size={14}/></Link>
            {event.baseline_version ? <Link href={`/compare?extension=${encodeURIComponent(event.extension_id)}&from=${encodeURIComponent(event.baseline_version)}&to=${encodeURIComponent(event.target_version)}`}>Compare versions <ArrowRight size={14}/></Link> : null}
            {event.state === "comparison_ready" ? <button type="button" onClick={() => void openDetail(event)} aria-label={`View comparison for ${event.extension_id} ${event.target_version}`}>View comparison</button> : null}
          </div>
        </article>
      )) : null}
      {detail.kind === "loading" ? <p className="workspaceMessage" role="status"><LoaderCircle className="spin"/> Loading comparison for {detail.event.extension_id}@{detail.event.target_version}…</p> : null}
      {detail.kind === "error" ? <p className="previewError" role="alert">The comparison for {detail.event.extension_id}@{detail.event.target_version} could not be verified. Refresh the release queue before trying again.</p> : null}
      {detail.kind === "ready" ? <ComparisonDetail event={detail.event} detail={detail.detail} /> : null}
    </section>
  );
}

function ComparisonDetail({ event, detail }: { event: ReleaseEvent; detail: ReleaseDetail }) {
  const changes = detail.comparison_available === true ? detail.changes : undefined;
  return <div className="releaseComparison" role="region" aria-label="Selected release comparison">
    <header><span>{event.extension_id}</span><strong>{event.baseline_version || "baseline pending"} → {event.target_version}</strong></header>
    {changes ? <>
      <p>Recorded scan outcomes: {detail.from?.decision || "unknown"} / {detail.from?.severity || "unknown"} → {detail.to?.decision || "unknown"} / {detail.to?.severity || "unknown"}. Historical evidence, not a current approval.</p>
      <div>
        <p>Recorded differences; evidence may be incomplete.</p>
        <p><strong>Added:</strong> {Array.isArray(changes.capabilities?.added) ? changes.capabilities.added.join(", ") || "No capabilities" : "Capabilities unavailable"} · {deltaCount(changes.findings?.total_added, changes.findings?.added)} findings · {deltaCount(changes.dependencies?.total_added, changes.dependencies?.added)} dependencies · {deltaCount(changes.files?.total_added, changes.files?.added)} files</p>
        <p><strong>Removed:</strong> {Array.isArray(changes.capabilities?.removed) ? changes.capabilities.removed.join(", ") || "No capabilities" : "Capabilities unavailable"} · {deltaCount(changes.findings?.total_removed, changes.findings?.removed)} findings · {deltaCount(changes.dependencies?.total_removed, changes.dependencies?.removed)} dependencies · {deltaCount(changes.files?.total_removed, changes.files?.removed)} files</p>
        <p><strong>Modified files:</strong> {deltaCount(changes.files?.total_changed, changes.files?.changed)}</p>
      </div>
    </> : <p>{detail.comparison_error || "Comparison evidence is not available for this event."} No comparison or approval has been confirmed.</p>}
  </div>;
}

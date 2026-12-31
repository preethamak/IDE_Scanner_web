"use client";

import Link from "next/link";
import { ArrowRight, BadgeCheck, Search, Star, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ExtensionIcon from "@/app/ExtensionIcon";
import type { DiscoveryResponse, DiscoveryResult } from "@/lib/types";

type Props = {
  initialQuery?: string;
  onSelect?: (item: DiscoveryResult) => void;
  submitLabel?: string;
  placeholder?: string;
  compact?: boolean;
  themed?: boolean;
  allowOpenVsxSelection?: boolean;
};

export default function ExtensionSearch({ initialQuery = "", onSelect, submitLabel = "Search", placeholder = "Name, publisher.extension, Marketplace URL, or VS Code URI", compact = false, themed = false, allowOpenVsxSelection = false }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [data, setData] = useState<DiscoveryResponse | null>(null);
  const [registry, setRegistry] = useState("");
  const [loading, setLoading] = useState(Boolean(initialQuery));
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  async function search(value = query, provider = registry) {
    const clean = value.trim();
    if (!clean) {
      request.current?.abort();
      setLoading(false);
      setData(null);
      setError("Please enter an extension name");
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError(""); setData(null);
    try {
      const params = new URLSearchParams({ q: clean });
      if (provider) params.set("registry", provider);
      const response = await fetch(`/api/marketplace/search?${params}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Registry search is unavailable.");
      if (!controller.signal.aborted) setData(body as DiscoveryResponse);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Registry search is unavailable.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => { if (!initialQuery) return; const timer = window.setTimeout(() => { void search(initialQuery); }, 0); return () => window.clearTimeout(timer); // initial route query is an external navigation input
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);
  const profileHref = (item: DiscoveryResult) => item.registry === "openvsx"
    ? `/extensions/open-vsx/${encodeURIComponent(item.extension_id)}`
    : `/extensions/${encodeURIComponent(item.extension_id)}`;
  const exact = data?.exact_matches || (data?.exact_match ? [data.exact_match] : []);
  const allResults = [...exact, ...(data?.matching_extensions || []), ...(data?.related_extensions || [])];
  const nameCounts = new Map<string, number>();
  for (const item of allResults) {
    const key = item.display_name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const actionIdentity = (item: DiscoveryResult) => `${item.display_name} (${item.extension_id}), ${marketplaceLabel(item.registry)}${item.version ? `, listed version ${item.version}` : ""}`;
  const profileLabel = (item: DiscoveryResult) => (nameCounts.get(item.display_name.trim().toLowerCase()) || 0) > 1
    ? `Open profile: ${actionIdentity(item)}` : `Open ${item.display_name} extension profile`;
  const open = (item: DiscoveryResult) => onSelect && (allowOpenVsxSelection || item.registry !== "openvsx") ? <button type="button" aria-label={`Choose release: ${actionIdentity(item)}`} onClick={() => onSelect(item)}>Choose release <ArrowRight size={15} aria-hidden="true"/></button> : <Link className="discoveryProfileLink" href={profileHref(item)} aria-label={profileLabel(item)}>Open profile <ArrowRight size={15} aria-hidden="true"/></Link>;
  const resultCount = exact.length + (data?.matching_extensions?.length || 0) + (data?.related_extensions?.length || 0);
  const publisherCount = data?.matching_publishers?.length || 0;
  const resultStatus = loading ? "Searching the Extension Registry…" : data ? `Search complete for ${data.query}. ${resultCount} extension ${resultCount === 1 ? "result" : "results"}${publisherCount ? ` and ${publisherCount} publisher ${publisherCount === 1 ? "match" : "matches"}` : ""}.${data.unavailable_registries?.length ? ` Search could not reach ${data.unavailable_registries.map(marketplaceLabel).join(" or ")}.` : ""}` : "";
  return <div className={themed ? "themedSearch" : `extensionSearch ${compact ? "compact" : ""}`}>
    <form action="/registry" method="get" onSubmit={(event) => { event.preventDefault(); void search(); }}>
      <Search size={18}/><input name="q" value={query} onChange={(event) => { setQuery(event.target.value); if (error) setError(""); }} placeholder={placeholder} aria-label="Find an extension" aria-invalid={Boolean(error)}/>
      <button className={themed ? undefined : "button buttonDark"} disabled={loading}>{loading ? "Searching…" : submitLabel}</button>
    </form>
    <label>Marketplace{" "}<select value={registry} onChange={(event) => {
      const provider = event.target.value;
      setRegistry(provider);
      if (query.trim()) void search(query, provider);
    }}><option value="">Both marketplaces</option><option value="vs-marketplace">VS Marketplace</option><option value="openvsx">Open VSX</option></select></label>
    <p className={loading ? "discoveryLoading" : "gr:sr-only"} role="status" aria-label={loading ? "Searching the Extension Registry…" : undefined} aria-live="polite" aria-atomic="true">{resultStatus}</p>
    {error ? <p className="discoveryError" role="alert">{error}</p> : null}
    {data ? <div className="discoveryResults">
      {data.matching_publishers?.length ? <section className="publisherMatches"><span>Publisher</span>{data.matching_publishers.map((publisher) => <Link key={`${publisher.registry}-${publisher.publisher}`} href={`/publishers/${encodeURIComponent(publisher.publisher)}`}><UsersRound/><div><strong>{publisher.display_name}{publisher.verified ? <BadgeCheck aria-label="Verified Marketplace publisher"/> : null}</strong><small>@{publisher.publisher} · View published extensions</small></div><ArrowRight/></Link>)}</section> : null}
      {data.unavailable_registries?.length ? <p>Search couldn’t reach {data.unavailable_registries.map(marketplaceLabel).join(" or ")}. Results below are from the available source.</p> : null}
      {exact.length ? <ResultGroup label={exact[0].match_reason === "exact_identity" ? "Exact identity match" : "Exact extension name"} items={exact} action={open}/> : null}
      {data.matching_extensions.length ? <ResultGroup label="Matching extensions" items={data.matching_extensions} action={open}/> : null}
      {data.related_extensions.length ? <ResultGroup label="Related extensions" items={data.related_extensions} action={open}/> : null}
      {!exact.length && !data.matching_extensions.length && !data.related_extensions.length ? <p className="exactMiss">No results for <code>{data.query}</code>.</p> : null}
    </div> : null}
  </div>;
}

function ResultGroup({ label, items, action }: { label: string; items: DiscoveryResult[]; action: (item: DiscoveryResult) => React.ReactNode }) {
  return <section className="discoveryGroup"><span>{label}</span>{items.map((item) => <article key={`${item.registry}-${item.extension_id}`}><ExtensionIcon iconUrl={item.icon_url} publisher={item.publisher} name={item.display_name}/><div><strong>{item.display_name}{item.publisher_verified ? <BadgeCheck aria-label={item.registry === "openvsx" ? "Verified by Open VSX" : "Verified publisher domain on VS Marketplace"}/> : null}</strong><code>{item.extension_id} · {item.version}</code><small>{marketplaceLabel(item.registry)} · {formatInstalls(item.install_count)} {item.registry === "openvsx" ? "downloads" : "installs"}{item.rating_count ? <> · <Star/> {item.rating_average.toFixed(1)} ({formatInstalls(item.rating_count)})</> : ""}</small></div>{action(item)}</article>)}</section>;
}

function formatInstalls(value: number) {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function marketplaceLabel(registry: string | undefined) {
  return registry === "openvsx" ? "Open VSX" : "VS Marketplace";
}

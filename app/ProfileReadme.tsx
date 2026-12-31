"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { selectPackagedReadme } from "@/lib/dossierPresentation";
import type { MarketplaceRegistry } from "@/lib/marketplace";
import type { ReportFile } from "@/lib/reportContract";

const Markdown = dynamic(() => import("@/app/Markdown"), { ssr: false });

type Props = {
  extensionId: string;
  version: string;
  registry: MarketplaceRegistry;
  scanId?: string;
  files?: ReportFile[];
  documentationUrl: string;
};

export default function ProfileReadme({ extensionId, version, registry, scanId, files = [], documentationUrl }: Props) {
  const readme = selectPackagedReadme(files);
  const base = `/api/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`;
  const packaged = readme?.preview_available && scanId
    ? `${base}/source?path=${encodeURIComponent(String(readme.path))}&scan=${encodeURIComponent(scanId)}`
    : "";
  const published = `${base}/readme?registry=${registry}`;
  const [result, setResult] = useState<{ key: string; source: string; packaged: boolean }>();
  const key = `${packaged}|${published}`;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      async function read(url: string) {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return "";
        const body = await response.json();
        return typeof body.content === "string" ? body.content : "";
      }
      const fromScan = packaged ? await read(packaged).catch(() => "") : "";
      const source = fromScan || (!controller.signal.aborted ? await read(published).catch(() => "") : "");
      if (!controller.signal.aborted) setResult({ key, source, packaged: Boolean(fromScan) });
    }
    void load();
    return () => controller.abort();
  }, [key, packaged, published]);

  return <section id="readme" className="profileSection profileReadme">
    <header><span>README</span><h2>About this extension</h2></header>
    {result?.key !== key ? <p role="status">Loading README…</p> : result.source ? <>
      <p>{result.packaged ? "From the scanned package" : "Published by the extension author"} · {version}</p>
      <Markdown source={result.source} />
    </> : null}
    <p><a href={documentationUrl} target="_blank" rel="noreferrer">Open the publisher’s documentation</a></p>
  </section>;
}

import type { Metadata } from "next";
import ExtensionRegistryPage from "@/app/PublicScanPage";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const params = await searchParams;
  const history = params.view === "history";
  const page = typeof params.page === "string" ? Number(params.page) : 1;
  const query = new URLSearchParams();
  if (history) query.set("view", "history");
  if (Number.isSafeInteger(page) && page > 1) query.set("page", String(page));
  const canonical = query.size ? `/registry?${query}` : "/registry";
  const title = (history ? "VS Code release history" : "VS Code Extension Registry")
    + (query.has("page") ? ` · Page ${page}` : "");
  const description = history
    ? "Browse published security reports for specific VS Code extension versions."
    : "Search VS Code and Open VSX extensions and inspect the security report for each release.";
  const filtered = ["q", "filter", "severity", "outcome", "sort", "retry"].some(key => Boolean(params[key]));
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { title, description, url: canonical, type: "website" },
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
  };
}

export default ExtensionRegistryPage;

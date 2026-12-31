import { getPublicSecurityFeed } from "@/lib/productData";

const ORIGIN = "https://abscissa.dev";

export async function GET() {
  const detections = await getPublicSecurityFeed(40);
  const entries = detections
    .filter((item) => item.scan_id && item.extension_id && item.version)
    .sort((left, right) => right.scanned_at.localeCompare(left.scanned_at))
    .map((item) => {
      const path = [item.extension_id, item.version, item.scan_id].map(encodeURIComponent);
      const url = xml(`${ORIGIN}/extensions/${path[0]}/versions/${path[1]}/scans/${path[2]}`);
      const publication = new Date(item.scanned_at);
      const decision = item.decision === "block" ? "GuardRails blocked" : "GuardRails flagged for review";
      return `<item><title>${xml(`${item.display_name} ${item.version} · ${decision}`)}</title><link>${url}</link><guid>${url}</guid>${Number.isFinite(publication.valueOf()) ? `<pubDate>${publication.toUTCString()}</pubDate>` : ""}<description>${xml(item.decision_reason)}</description></item>`;
    }).join("");

  const body = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GuardRails published detections</title><link>${ORIGIN}/detections</link><description>Extension releases flagged for review or blocked by GuardRails.</description><atom:link href="${ORIGIN}/detections/feed.xml" rel="self" type="application/rss+xml"/>${entries}</channel></rss>`;
  return new Response(body, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=300" },
  });
}

function xml(value: string) {
  return value.replace(/[<&>"']/g, (character) => ({
    "<": "&lt;", "&": "&amp;", ">": "&gt;", "\"": "&quot;", "'": "&apos;",
  })[character] || character);
}

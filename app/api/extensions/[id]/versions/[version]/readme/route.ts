import { NextResponse } from "next/server";
import { isConcreteVersion, marketplaceReadmeUrl, normalizeMarketplaceId } from "@/lib/marketplace";
import { readMarketplaceText } from "@/lib/marketplaceText";

const MAX_README_BYTES = 256 * 1024;

export async function GET(request: Request, { params }: { params: Promise<{ id: string; version: string }> }) {
  const { id, version } = await params;
  const registry = new URL(request.url).searchParams.get("registry");
  if (!isConcreteVersion(version) || (registry !== "vs-marketplace" && registry !== "openvsx")) {
    return NextResponse.json({ error: "Select an exact marketplace release." }, { status: 400 });
  }
  try {
    if (normalizeMarketplaceId(id) !== id) throw new Error("Invalid extension ID");
  } catch {
    return NextResponse.json({ error: "Invalid extension ID." }, { status: 400 });
  }
  try {
    const asset = await marketplaceReadmeUrl(id, version, registry);
    const content = asset && await readMarketplaceText(new URL(asset), MAX_README_BYTES);
    if (!content) return NextResponse.json({ error: "Publisher README unavailable." }, { status: 404 });
    return NextResponse.json({ content }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600" } });
  } catch {
    return NextResponse.json({ error: "Publisher README unavailable." }, { status: 502 });
  }
}

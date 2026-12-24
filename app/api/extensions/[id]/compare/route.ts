import { NextResponse } from "next/server";
import { requestScanEvidence } from "@/lib/requestScanEvidence";
import { verifyComparisonCandidate } from "@/lib/comparisonGate";
import { comparisonAvailability, comparisonEvidence, compareAssessmentRecommendation, compareScanEvidence, evidenceAttribution, summarizeScan } from "@/lib/extensionComparison";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const fromScanId = url.searchParams.get("fromScanId") || undefined;
  const toScanId = url.searchParams.get("toScanId") || undefined;
  if (!from || !to || from === to) return NextResponse.json({ error: "Two different versions are required." }, { status: 400 });
  const extensionId = decodeURIComponent(id);
  const read = await requestScanEvidence(request, { includeOwnedNotice: true });
  if (!read) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  const [leftProduct, rightProduct] = await Promise.all([read(extensionId, from, fromScanId), read(extensionId, to, toScanId)]);
  const leftData = comparisonEvidence(leftProduct, extensionId, from, fromScanId);
  const rightData = comparisonEvidence(rightProduct, extensionId, to, toScanId);
  const summaries = { from: summarizeScan(from, leftData), to: summarizeScan(to, rightData) };
  const availability = comparisonAvailability(leftData, rightData);
  const gate = await verifyComparisonCandidate(extensionId, to, leftData, rightData);
  const assessment = compareAssessmentRecommendation(summaries.from, summaries.to, availability.comparable, gate);
  if (!availability.comparable) return NextResponse.json({
    comparable: false, ...assessment, missing: [leftData.scan?.analysis_status !== "complete" || leftData.detail_state !== "complete" ? from : null, rightData.scan?.analysis_status !== "complete" || rightData.detail_state !== "complete" ? to : null].filter(Boolean),
    reason: availability.reason, ...summaries,
  }, { headers });
  return NextResponse.json({ comparable: true, ...assessment, extension_id: extensionId, attribution: evidenceAttribution(leftData, rightData), ...summaries, changes: compareScanEvidence(leftData, rightData) }, { headers });
}

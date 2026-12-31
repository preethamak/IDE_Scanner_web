import { expect, it } from "vitest";
import { publishedReportCorrection } from "@/lib/publishedReportCorrections";

it("attaches the published case study to the superseded scan only", () => {
  expect(publishedReportCorrection("02dbeb9d-d7a9-4dac-b9fa-52358078e54b")).toMatchObject({
    extension_id: "redhat.fabric8-analytics",
    version: "1.1.0",
    state: "corrected",
    reference_url: "/research/redhat-fabric8-analytics-false-positive",
  });
  expect(publishedReportCorrection("replacement-report")).toBeNull();
});

import { describe, it, expect } from "vitest";
import { rehearseScale, scaleReportFixture } from "./pilot-scale-rehearsal.mjs";

describe("offline private DO scale rehearsal",()=>{
  it("produces exact deterministic compacted reports and unchanged previews for a new release",()=>{
    const original=scaleReportFixture(0),next=scaleReportFixture(0,"1.1.0");
    expect(scaleReportFixture(0)).toEqual(original);
    expect(next.report).not.toEqual(original.report);
    expect(next.previews).toEqual(original.previews);
    expect(JSON.parse(original.report).extensions[0].artifact_inventory.source_previews).toBeUndefined();
    expect(JSON.parse(original.report).extensions[0].artifact_inventory.files).toHaveLength(2000);
  });
  it("uses real SQLite, retains earlier release bytes, deduplicates four unchanged previews and exact retries",async()=>{
    const result=await rehearseScale(20);
    expect(result.distinctExtensions).toBe(20);
    expect(result.retainedReleases).toBe(22);
    expect(result.tiers).toEqual({small:16,medium:3,large:1});
    expect(result.objects).toBe(102);
    expect(result.phases.initial.rpcRequests).toBe(300);
    expect(result.phases.readback.rpcRequests).toBe(100);
    expect(result.phases.retry.rowsChanged).toBe(0);
    expect(result.phases.revision.rowsChanged).toBe(4);
    expect(result.physicalBytes).toBeGreaterThan(result.payloadBytes);
    expect(result.activationAuthorized).toBe(false);
  });
  it("rehearses the prior high-entropy pilot shape without changing preview keys",async()=>{
    const result=await rehearseScale(2,"ceiling");
    expect(result.profile).toBe("ceiling");
    expect(result.tiers.large).toBe(2);
    expect(result.objects).toBe(11);
    expect(result.phases.retry.rowsChanged).toBe(0);
  });
  it("rejects out-of-scope workloads",async()=>{
    await expect(rehearseScale(1001,"ceiling")).rejects.toThrow("profile must be mixed or ceiling");
    await expect(rehearseScale(10001)).rejects.toThrow("count must be 1-10000");
    await expect(rehearseScale(0)).rejects.toThrow("count must be 1-10000");
  });
});

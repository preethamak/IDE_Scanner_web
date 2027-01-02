import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { encodeReportObject, readReportObject } from "./cloudflare-report-object-storage.mjs";
import { durableReportShardName, createDurableReportShard, stageVerifiedDurableReportObject } from "./durable-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "./durable-report-object-storage.fixture.mjs";
import { rehearseScale } from "./private-do-pilot/pilot-scale-rehearsal.mjs";

const fixtures=[];
function local(options){const f=createSqliteDurableArchiveFixture(options);fixtures.push(f);return f;}
afterEach(()=>{for(const f of fixtures.splice(0))f.close();});
const payload=JSON.stringify({fixture:"exact private report"});
const {marker,body}=encodeReportObject(payload);
const shardName=durableReportShardName(marker.key);
const stage=(f,text=payload)=>stageVerifiedDurableReportObject(f.namespace,text);

describe("inactive single-RPC exact report staging",()=>{
  it("returns an exact caller-verified marker in one RPC, and exact retry writes nothing",async()=>{
    const f=local();
    expect(await stage(f)).toEqual({marker,created:true});
    expect(f.metrics.rpcRequests).toBe(1);
    const before=f.metrics.rowsChanged;
    expect(await stage(f)).toEqual({marker,created:false});
    expect(f.metrics.rpcRequests).toBe(2);
    expect(f.metrics.rowsChanged).toBe(before);
    expect(await readReportObject(f.bucket,marker)).toBe(payload);
  });
  it("deduplicates concurrent requests, preserves exact capacity across multiple shards",async()=>{
    const f=local();
    let other;
    for(let i=0;i<100;i++){
      const text=JSON.stringify({other:i});
      if(durableReportShardName(encodeReportObject(text).marker.key)!==shardName){other=text;break;}
    }
    expect(other).toBeDefined();
    const results=await Promise.all([stage(f),stage(f),stage(f,other),stage(f,other)]);
    expect(results.map(x=>x.created)).toEqual([true,false,true,false]);
    expect(f.metrics.rpcRequests).toBe(4);
    expect(f.shards.size).toBe(2);
    for(const fixture of f.shards.values())expect(fixture.archive.capacity().objectCount).toBe(1);
    expect(await readReportObject(f.bucket,results[0].marker)).toBe(payload);
    expect(await readReportObject(f.bucket,results[2].marker)).toBe(other);
  });
  it("actually reads committed bytes after sync, never acknowledges corrupted post-sync storage",async()=>{
    const f=local(), {db,storage}=f.getShard(shardName);
    const corrupt=Buffer.from(body);corrupt[corrupt.length-1]^=255;
    const archive=createDurableReportShard({...storage,async sync(){
      await storage.sync();
      db.prepare("UPDATE report_objects SET body=? WHERE object_key=?").run(corrupt,marker.key);
    }},shardName);
    await expect(archive.stageExactReportObject(marker.key,body)).rejects.toThrow(/integrity/);
    expect(Buffer.from(db.prepare("SELECT body FROM report_objects WHERE object_key=?").get(marker.key).body)).toEqual(corrupt);
  });
  it("returns original stored compression, not the input encoding",async()=>{
    const f=local(), original=gzipSync(payload,{level:1});
    await f.bucket.put(marker.key,original);
    const {size,bytes,created}=await f.getShard(shardName).archive.stageExactReportObject(marker.key,body);
    expect(created).toBe(false);
    expect(size).toBe(original.length);
    expect(Buffer.from(bytes)).toEqual(original);
    await expect(stage(f)).resolves.toEqual({marker,created:false});
  });
  it("fails closed on malformed or unavailable RPC, never falls back",async()=>{
    const f=local();
    const fake={getByName:()=>({stageExactReportObject:async()=>({created:true,size:1,bytes:new ArrayBuffer(1)})})};
    await expect(stageVerifiedDurableReportObject(fake,payload)).rejects.toThrow(/integrity/);
    await expect(stageVerifiedDurableReportObject({getByName:()=>({})},payload)).rejects.toThrow(/unavailable/);
    const failure={getByName:()=>({stageExactReportObject:async()=>{throw Error('transport lost');}})};
    await expect(stageVerifiedDurableReportObject(failure,payload)).rejects.toThrow(/transport lost/);
    expect(f.metrics.rpcRequests).toBe(0);
  });
  it("rejects corrupt stored bytes without replacing them",async()=>{
    const f=local();
    await stage(f);
    const bad=Buffer.from(body);bad[bad.length-1]^=255;
    const {db}=f.getShard(shardName);
    db.prepare("UPDATE report_objects SET body=? WHERE object_key=?").run(bad,marker.key);
    await expect(stage(f)).rejects.toThrow(/integrity/);
    expect(Buffer.from(db.prepare("SELECT body FROM report_objects WHERE object_key=?").get(marker.key).body)).toEqual(bad);
  });
  it("rejects wrong key and wrong shard",async()=>{
    const f=local(),wrong="report-archive-v1-"+(marker.sha256[0]==="0"?"1":"0");
    await expect(f.getShard(wrong).archive.stageExactReportObject(marker.key,body)).rejects.toThrow(/shard/);
    await expect(f.getShard(shardName).archive.stageExactReportObject(marker.key,encodeReportObject("{}").body)).rejects.toThrow(/integrity/);
  });
  it("preserves payload/physical caps and rolls back failed writes",async()=>{
    const f=local({maxPayloadBytes:body.length-1});
    await expect(stage(f)).rejects.toMatchObject({status:507});
    expect(f.getShard(shardName).archive.capacity().objectCount).toBe(0);
    const p=local({maxPhysicalBytes:32768}),big=JSON.stringify(randomBytes(256*1024).toString("base64"));
    await expect(stage(p,big)).rejects.toMatchObject({status:507});
    expect(p.getShard(durableReportShardName(encodeReportObject(big).marker.key)).archive.capacity().objectCount).toBe(0);
    const r=local();
    r.failWrites(/UPDATE report_archive_capacity/);
    await expect(stage(r)).rejects.toThrow(/Injected SQLite/);
    expect(r.getShard(shardName).archive.capacity().objectCount).toBe(0);
    r.failWrites(null);
    await expect(stage(r)).resolves.toEqual({marker,created:true});
  });
  it("never acknowledges failed sync, exact retry can recover without a duplicate",async()=>{
    const f=local();
    f.failSync();
    await expect(stage(f)).rejects.toThrow(/sync failure/);
    await expect(stage(f)).rejects.toThrow(/sync failure/);
    f.failSync(false);
    await expect(stage(f)).resolves.toEqual({marker,created:false});
    expect(f.getShard(shardName).archive.capacity().objectCount).toBe(1);
  });
  it("round trips chunked payload and rejects missing chunk",async()=>{
    const f=local(),big=JSON.stringify(randomBytes(3*1024*1024).toString("base64"));
    const obj=await stage(f,big),{db}=f.getShard(durableReportShardName(obj.marker.key));
    expect(await readReportObject(f.bucket,obj.marker)).toBe(big);
    db.prepare("DELETE FROM report_object_chunks WHERE object_key=? AND chunk_index=1").run(obj.marker.key);
    await expect(stage(f,big)).rejects.toThrow(/integrity/);
  });
  it("compares real SQLite 20-ID baseline with candidate and keeps independent readbacks",async()=>{
    const a=await rehearseScale(20),b=await rehearseScale(20,"mixed","single-rpc");
    expect(b.phases.initial.rpcRequests).toBe(100);
    expect(a.phases.initial.rpcRequests).toBe(300);
    expect(b.phases.readback.rpcRequests).toBe(100);
    expect(a.phases.readback.rpcRequests).toBe(100);
    expect(b.totals.rowsChanged).toBe(a.totals.rowsChanged);
    expect(b.objects).toBe(a.objects);
    expect(b.shards).toEqual(a.shards);
    expect(b.activationAuthorized).toBe(false);
  });
});

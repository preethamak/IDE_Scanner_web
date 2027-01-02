import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildCandidateManifest, encodeCandidateManifest, manifestDigest } from "./candidate-manifest.mjs";

const scannerBuild="a".repeat(40);
const script=fileURLToPath(new URL("./queue-cloudflare-candidate-scans.mjs",import.meta.url));
const fixedNow="2027-01-02T12:00:00.000Z";
const now=()=>fixedNow;
const fresh=(id,rank=1)=>({extensionId:"fixture."+id,version:"1.0.0",rank,source:"marketplace"});
const cached=(id,rank=1,registry="unknown")=>({extensionId:"fixture."+id,version:"1.0.0",rank,source:"d1-catalog",registry});
function run({candidates=[fresh("one")],generatedAt=now(),offset=0,count=1,planning=false,crossMidnight=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),"pinned-candidate-entry-"));
  try {
    const bin=join(dir,"bin");mkdirSync(bin);
    const trace=join(dir,"trace"), writes=join(dir,"writes"), manifest=join(dir,"manifest.json"), plan=join(dir,"plan.json");
    const content=encodeCandidateManifest(buildCandidateManifest({scannerBuild,candidates,observedAt:generatedAt}));
    writeFileSync(manifest,content);
    const fakeNpx=join(bin,"npx");
    writeFileSync(fakeNpx,"#!"+process.execPath+"\n"+[
      'const fs=require("node:fs"),a=process.argv.slice(2);',
      'fs.appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify(a)+"\\n");',
      'if(a.slice(0,3).join(" ")!=="wrangler d1 execute"||!a.includes("--remote"))process.exit(90);',
      'const file=a.indexOf("--file"),command=a[a.indexOf("--command")+1]||"";',
      'if(file>=0){fs.appendFileSync(process.env.FIXTURE_WRITES,fs.readFileSync(a[file+1],"utf8"));process.exit(0);}',
      'let rows;',
      'if(command.includes("registry_product_chunks"))rows=[];',
      'else if(command.includes("FROM app_scan_publication_releases r"))rows=[{id:"active",scanner_build:"a".repeat(40),expected_reports:1,report_count_at_activation:1,release_report_count:1,accuracy_gate_corpus_id:"c",accuracy_gate_corpus_version:"v",accuracy_gate_sha256:"b".repeat(64)}];',
      'else if(command.includes("SELECT extension_id,version"))rows=JSON.parse(process.env.FIXTURE_VERIFY);',
      'else process.exit(91);',
      'console.log(JSON.stringify([{success:true,results:rows}]));',
    ].join("\n"),{mode:0o700});
    const selected=candidates.slice(offset,offset+count);
    // Only a test process; mock Marketplace discovery for prior-plan comparison.
    const preload=join(dir,"mock-fetch.mjs");
    writeFileSync(preload,'const RealDate=Date;let calls=0;globalThis.Date=class extends RealDate {constructor(...args){super(...(args.length?args:[process.env.FIXTURE_CROSS_MIDNIGHT==="true"&&calls++>0?"2027-01-03T00:00:00.000Z":process.env.FIXTURE_NOW]));}static now(){return RealDate.parse(process.env.FIXTURE_NOW);}};globalThis.fetch=async()=>({ok:true,json:async()=>({results:[{extensions:[{publisher:{publisherName:"fixture"},extensionName:"one",versions:[{version:"1.1.0"}]}]}]})});');
    const env={...process.env,PATH:bin+delimiter+process.env.PATH,SCANNER_BUILD:scannerBuild,
      SCAN_BATCH_LIMIT:String(count),COHORT_LIMIT:String(count),COHORT_OFFSET:String(offset),MARKETPLACE_PAGE_COUNT:"1",
      PUBLICATION_FRESH_SINCE:"",REQUIRE_ACTIVE_RELEASE:planning?"false":"true",CLOUDFLARE_SCAN_DATABASE:"fixture-db",
      CANDIDATE_MANIFEST_PATH:planning?"":manifest,CANDIDATE_MANIFEST_SHA256:planning?"":manifestDigest(content),
      CANDIDATE_PLAN_ONLY:planning?"true":"",CANDIDATE_PLAN_OUT:planning?plan:"",
      CANDIDATE_PREVIOUS_MANIFEST_PATH:planning?manifest:"",CANDIDATE_PREVIOUS_MANIFEST_SHA256:planning?manifestDigest(content):"",
      FIXTURE_NOW:fixedNow,FIXTURE_CROSS_MIDNIGHT:String(crossMidnight),FIXTURE_TRACE:trace,FIXTURE_WRITES:writes,FIXTURE_VERIFY:JSON.stringify(selected.map(x=>({extension_id:x.extensionId,version:x.version})))};
    const child=spawnSync(process.execPath,["--import",preload,script],{env,encoding:"utf8",timeout:10000});
    const read=path=>{try{return readFileSync(path,"utf8");}catch{return "";}};
    return {status:child.status,stdout:child.stdout,stderr:child.stderr,trace:read(trace),writes:read(writes),plan:read(plan)};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it("rejects previous-day, future and malformed pinned metadata before any D1 call",()=>{
  const previous=new Date(Date.parse(fixedNow)-24*60*60*1000).toISOString(), future=new Date(Date.parse(fixedNow)+3600000).toISOString();
  for(const generatedAt of [previous,future,"invalid",now().replace(".000Z","Z").replace(/\.\d{3}Z$/,"Z")]){
    const r=run({generatedAt});expect(r.status).toBe(1);expect(r.stderr).toContain("freshly observed");expect(r.trace).toBe("");expect(r.writes).toBe("");expect(r.stdout).not.toContain("next_candidate_offset");
  }
});
it("rejects the entire selected window containing cached/unknown origin before any D1 call",()=>{
  for(const candidate of [cached("unknown"),cached("known",2,"openvsx"),{...fresh("unobserved",2),observation:"catalog-cache"}]){
    const r=run({candidates:[fresh("one"),candidate],count:2});expect(r.status).toBe(1);expect(r.stderr).toContain("unobserved or unknown-provider releases");expect(r.trace).toBe("");expect(r.writes).toBe("");expect(r.stdout).not.toContain("next_candidate_offset");
  }
});
it("preserves exact pinned offset and never substitutes neighboring cached candidates",()=>{
  const c=[cached("before",0),fresh("selected",1),cached("after",2)];
  const r=run({candidates:c,offset:1});
  expect(r.status).toBe(0);
  expect(r.writes).toContain("'fixture.selected'");expect(r.writes).not.toContain("'fixture.before'");expect(r.writes).not.toContain("'fixture.after'");
  const summary=JSON.parse(r.stdout);expect(summary.selected).toBe(1);expect(summary.candidate_offset).toBe(1);expect(summary.next_candidate_offset).toBe(2);expect(summary.reached_manifest_end).toBe(false);expect(summary.verification).toBe("passed");
  expect(r.trace.trim().split("\n")).toHaveLength(3);
});
it("out-of-range pinned window fails before D1 reads rather than silently advancing",()=>{
  const r=run({candidates:[fresh("one")],offset:1});expect(r.status).toBe(1);expect(r.stderr).toContain("no jobs were written");expect(r.trace).toBe("");expect(r.writes).toBe("");
});
it("historical previous manifest remains usable only for read-only release comparison",()=>{
  const r=run({generatedAt:new Date(Date.parse(fixedNow)-7*24*60*60*1000).toISOString(),planning:true});
  expect(r.status).toBe(0);expect(r.writes).toBe("");expect(r.trace.trim().split("\n")).toHaveLength(1);
  const plan=JSON.parse(r.plan);expect(plan.candidates[0].version).toBe("1.1.0");expect(plan.candidates[0].change).toBe("version-changed");
});

it("rechecks the same pinned window after the active release gate crosses UTC midnight",()=>{
  const r=run({crossMidnight:true});
  expect(r.status).toBe(1);expect(r.stderr).toContain("freshly observed");expect(r.writes).toBe("");
  expect(r.trace.trim().split("\n")).toHaveLength(1);
  expect(r.stdout).not.toContain("next_candidate_offset");
});

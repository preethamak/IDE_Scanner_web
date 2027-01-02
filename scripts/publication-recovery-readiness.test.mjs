import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

const workflow=readFileSync(new URL("../.github/workflows/recover-publication-cohort.yml",import.meta.url),"utf8");
function step(id) {
  const lines=workflow.split("\n"), start=lines.findIndex(l=>l.trim()===("id: "+id));
  const run=lines.findIndex((l,i)=>i>start&&l.trim()==="run: |");
  const end=lines.findIndex((l,i)=>i>run&&/^      - name:/.test(l));
  return lines.slice(run+1,end<0?undefined:end).map(l=>l.slice(10)).join("\n");
}
function execute(id,{status=0,out="",err="",capacity="500000000",metaStatus=0,metaOut='{"database_size":499999999}',metaErr=""}={}) {
  const dir=mkdtempSync(join(tmpdir(),"recovery-read-test-"));
  const outputs=join(dir,"outputs"), trace=join(dir,"trace");
  try {
    const stub=[
      'npx() {',
      '  printf "%s\\n" "$*" >> "$TRACE"',
      '  if [[ "$*" == *"d1 info"* ]]; then',
      '    printf "%s" "$FIXTURE_META_OUT"',
      '    printf "%s" "$FIXTURE_META_ERR" >&2',
      '    return "$FIXTURE_META_STATUS"',
      '  fi',
      '  printf "%s" "$FIXTURE_STDOUT"',
      '  printf "%s" "$FIXTURE_STDERR" >&2',
      '  return "$FIXTURE_STATUS"',
      '}',
    ].join("\n");
    const result=spawnSync("bash",["-e","-c",stub+"\n"+step(id)],{
      encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:outputs,TRACE:trace,CLOUDFLARE_API_TOKEN:"fixture",
        D1_SCAN_CAPACITY_BYTES:capacity,CLOUDFLARE_SCAN_DATABASE:"fixture-db",SCANNER_BUILD:"a".repeat(40),
        FRESH_SINCE:new Date(Date.now()-7200000).toISOString(),EXPECTED_REPORTS:"250",
        FIXTURE_STATUS:String(status),FIXTURE_STDOUT:out,FIXTURE_STDERR:err,FIXTURE_META_STATUS:String(metaStatus),FIXTURE_META_OUT:metaOut,FIXTURE_META_ERR:metaErr}
    });
    const read=path=>{try{return readFileSync(path,"utf8");}catch{return "";}};
    return {status:result.status,stdout:result.stdout,stderr:result.stderr,outputs:read(outputs),trace:read(trace)};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it("blocks scheduled promotion at exact storage cap before any row query",()=>{
  const r=execute("active",{metaOut:'{"database_size":500000000}'});
  expect(r.status).toBe(1);expect(r.outputs).toContain("reason=d1_storage_capacity");
  expect(r.trace).toContain("d1 info");expect(r.trace).not.toContain("d1 execute");
  expect(workflow).toMatch(/if: steps\.promotion_gate\.outputs\.skip != 'true' && steps\.active\.outputs\.available == 'true' && steps\.active\.outputs\.skip != 'true'/);
  expect(workflow).toMatch(/if: steps\.active\.outputs\.available == 'true' && steps\.cohort\.outputs\.ready == 'true'/);
});
it("only known in-budget metadata permits the existing read steps",()=>{
  for(const out of ['{"database_size":499999999}','{"file_size":42}']){
    const r=execute("active",{metaOut:out,metaErr:"warning",out:'[{"success":true,"results":[]}]'} );
    expect(r.status).toBe(0);expect(r.outputs).toBe("available=true\nalready_active=false\n");
  }
  for(const out of ['{}','not-json','{"database_size":-1}','{"database_size":"42"}']){
    const r=execute("active",{metaOut:out});
    expect(r.status).toBe(1);expect(r.outputs).toContain("reason=d1_capacity_unknown");
  }
  expect(execute("active",{capacity:"oops"}).trace).toBe("");
});
it("explicit daily row read cap defers but storage/ambiguous errors stop; raw provider detail stays out of logs",()=>{
  for(const id of ["capacity","active","cohort"]){
    for(const stream of ["out","err"]){
      const call=(status,text)=>id==="capacity"?execute("active",{metaStatus:status,[stream==="out"?"metaOut":"metaErr"]:text}):execute(id,{status,[stream]:text});
      const r=call(1,"D1 daily row-read limit exceeded; private fixture SQL");
      expect(r.status).toBe(0);expect(r.outputs).toContain("reason=d1_row_read_quota");
      expect(r.outputs).not.toContain("ready=true");expect(r.stderr).not.toContain("private fixture SQL");
      const full=call(1,"exceeded maximum database size; daily row-read limit; private fixture SQL");
      expect(full.status).toBe(1);expect(full.outputs).toContain("reason=d1_storage_capacity");
      expect(full.stderr).not.toContain("private fixture SQL");
      const unknown=call(75,"7500 private fixture SQL");
      expect(unknown.status).toBe(1);expect(unknown.outputs).toContain(id==="capacity"?"reason=d1_capacity_unknown":"reason=d1_read_failed");
    }
  }
});
it("cohort success requires an explicit complete integer count; malformed response never dispatches",()=>{
  const pending=execute("cohort",{out:'[{"success":true,"results":[{"ready":0}]}]'});
  expect(pending.status).toBe(0);expect(pending.stdout).toContain("0 of 250");expect(pending.outputs).toBe("");
  const ready=execute("cohort",{out:'[{"success":true,"results":[{"ready":250}]}]'});
  expect(ready.status).toBe(0);expect(ready.outputs).toBe("ready=true\n");
  for(const out of ['[]','[{"success":true,"results":[{"ready":"250"}]}]','not-json']){
    const r=execute("cohort",{out});
    expect(r.status).toBe(1);expect(r.outputs).not.toContain("ready=true");
  }
});

it("known fresh active cohort stays on the existing no-promotion path",()=>{
  const old=new Date(Date.now()-3600000).toISOString();
  const row={scanner_build:"a".repeat(40),expected_reports:250,report_count_at_activation:250,dated_reports:250,oldest_scan_at:old,newest_scan_at:old};
  const fresh=execute("active",{out:JSON.stringify([{success:true,results:[row]}])});
  expect(fresh.status).toBe(0);expect(fresh.outputs).toBe("available=true\nalready_active=true\n");
  const stale=execute("active",{out:JSON.stringify([{success:true,results:[{...row,dated_reports:249}]}])});
  expect(stale.status).toBe(0);expect(stale.outputs).toBe("available=true\nalready_active=false\n");
  const malformed=execute("active",{out:'[{"success":false,"results":[]}]'});
  expect(malformed.status).toBe(1);expect(malformed.outputs).toContain("reason=d1_read_failed");
});

it("missing or ambiguous success and extraneous result rows fail closed",()=>{
  for(const out of ['[{"results":[{"ready":250}]}]','[{"success":"true","results":[{"ready":250}]}]','[{"success":true,"results":[{"ready":250},{"ready":250}]}]','[{"success":true,"results":[{"ready":250}]},{"success":true,"results":[{"ready":0}]}]']){
    const r=execute("cohort",{out});expect(r.status).toBe(1);expect(r.outputs).not.toContain("ready=true");
  }
  const r=execute("active",{out:'[{"success":true,"results":[{},{}]}]'});
  expect(r.status).toBe(1);expect(r.outputs).not.toContain("already_active");
});

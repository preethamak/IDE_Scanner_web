import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h=vi.hoisted(()=>({query:vi.fn(),connect:vi.fn(),pools:[],clients:[],sleep:vi.fn(async()=>{})}));
vi.mock("pg",async()=>{
  const real=await vi.importActual("pg");
  const {EventEmitter}=await import("node:events");
  // Actual pg.Pool implementation, only its wire client replaced. Failed
  // auth connections must be removed by the real pool before retry.
  class FakeClient extends EventEmitter {
    _queryable=true;
    _ending=false;
    constructor(){super();h.clients.push(this);}
    connect(cb){queueMicrotask(()=>cb(h.connect()));}
    query(sql,params,cb){Promise.resolve().then(()=>h.query(sql,params)).then(r=>cb(null,r),e=>cb(e));}
    end(cb){this._ending=true;queueMicrotask(()=>{this.emit("end");cb?.();});}
  }
  class Pool extends real.Pool {constructor(options){super({...options,Client:FakeClient});h.pools.push(this);}}
  return {Client:real.Client,Pool};
});
vi.mock("node:timers/promises",()=>({setTimeout:h.sleep}));

const timeout=()=>Object.assign(new Error("(EAUTHQUERY) auth_query secret check timed out"),{code:"XX000"});
const permanent=(message="password authentication failed",code="28P01")=>Object.assign(new Error(message),{code});
const activeReads=()=>h.query.mock.calls.filter(([sql])=>sql.startsWith("SELECT")&&sql.includes('"scan_publication_releases"'));
const writes=()=>h.query.mock.calls.filter(([sql])=>/^(INSERT|UPDATE|DELETE)/.test(sql));
let initialListeners;
beforeEach(()=>{
  vi.resetModules();h.query.mockReset();h.connect.mockReset();h.connect.mockReturnValue(undefined);h.pools.length=0;h.clients.length=0;h.sleep.mockClear();
  initialListeners=new Set(process.listeners("uncaughtException"));
  vi.stubEnv("DATABASE_URL","postgresql://fixture:synthetic@localhost/fixture");
  vi.stubEnv("SUPABASE_PASSWORD","");
  vi.stubEnv("SCANNER_BUILD_SHA","a".repeat(40));
  vi.stubEnv("CATALOG_COHORT_LIMIT","1");vi.stubEnv("MARKETPLACE_PAGE_COUNT","1");
  vi.stubEnv("SCAN_BATCH_LIMIT","1");vi.stubEnv("CATALOG_BULK_SCAN_ENABLED","false");
  vi.stubGlobal("fetch",vi.fn(async url=>({ok:true,json:async()=>String(url).includes("open-vsx.org")?{extensions:[]}:{results:[{extensions:[]}]}})));
  vi.spyOn(console,"warn").mockImplementation(()=>{});
  vi.spyOn(console,"log").mockImplementation(()=>{});
});
afterEach(async()=>{
  // Entry module installs a runtime exception handler after the initial
  // admission. Don't leak it into other imports/tests in this process.
  for(const listener of process.listeners("uncaughtException"))if(!initialListeners.has(listener))process.removeListener("uncaughtException",listener);
  for(const pool of h.pools){await pool.end();expect(pool.totalCount).toBe(0);expect(pool.waitingCount).toBe(0);}
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
});
function remainingQueries(sql) {
  if(sql.startsWith("SELECT")&&sql.includes('"registry_refreshes"'))return {rows:[{id:"r1",registry:"vs-marketplace"},{id:"r2",registry:"openvsx"}]};
  return {rows:[],rowCount:0};
}
describe("real catalog entry initial authentication retry",()=>{
  it("retries only the observed initial read and performs one refresh after authentication recovers",async()=>{
    h.connect.mockReturnValueOnce(timeout()).mockReturnValueOnce(timeout());
    h.query.mockImplementation(async sql=>remainingQueries(sql));
    await import("./refresh-catalog.mjs");
    expect(activeReads()).toHaveLength(1);expect(h.connect).toHaveBeenCalledTimes(4);expect(h.sleep.mock.calls).toEqual([[1000],[2000]]);
    expect(h.pools).toHaveLength(1);expect(h.pools[0].totalCount).toBe(2);expect(h.pools[0].idleCount).toBe(2);expect(h.clients).toHaveLength(4);
    expect(writes().filter(([sql])=>sql.startsWith("INSERT")&&sql.includes('"registry_refreshes"'))).toHaveLength(1);
    expect(writes().filter(([sql])=>sql.startsWith("UPDATE")&&sql.includes('"registry_refreshes"'))).toHaveLength(2);
    expect(writes().filter(([sql])=>sql.includes('"scan_jobs"'))).toHaveLength(0);
    const firstWrite=h.query.mock.calls.findIndex(([sql])=>/^(INSERT|UPDATE|DELETE)/.test(sql));
    expect(firstWrite).toBeGreaterThan(0);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(console.warn.mock.calls)).not.toContain("secret check");
  });
  it("bounded exhaustion stops before network discovery, writes or failure handler",async()=>{
    h.connect.mockReturnValue(timeout());
    await expect(import("./refresh-catalog.mjs")).rejects.toMatchObject({message:"Initial catalog database authentication timed out after 3 attempts; no catalog writes attempted.",code:"XX000"});
    expect(activeReads()).toHaveLength(0);expect(h.connect).toHaveBeenCalledTimes(3);expect(h.sleep.mock.calls).toEqual([[1000],[2000]]);
    expect(h.pools[0].totalCount).toBe(0);expect(h.pools[0].waitingCount).toBe(0);
    expect(writes()).toHaveLength(0);expect(fetch).not.toHaveBeenCalled();
    expect(process.listeners("uncaughtException").every(listener=>initialListeners.has(listener))).toBe(true);
  });
  it.each([
    permanent("password authentication failed: synthetic credential"),
    permanent("unrelated XX000 synthetic credential","XX000"),
    permanent("(EAUTHQUERY) auth_query secret check timed out","28P01"),
    permanent("ECONNRESET synthetic credential","ECONNRESET"),
  ])("does not retry unverified/credential failures or leak raw details",async error=>{
    h.connect.mockReturnValue(error);
    await expect(import("./refresh-catalog.mjs")).rejects.toMatchObject({message:"Initial catalog database read failed; not retrying an unverified connection error.",code:error.code});
    expect(activeReads()).toHaveLength(0);expect(h.connect).toHaveBeenCalledTimes(1);expect(h.sleep).not.toHaveBeenCalled();expect(console.warn).not.toHaveBeenCalled();
    expect(h.pools[0].totalCount).toBe(0);expect(h.pools[0].waitingCount).toBe(0);
    expect(writes()).toHaveLength(0);expect(fetch).not.toHaveBeenCalled();
    expect(process.listeners("uncaughtException").every(listener=>initialListeners.has(listener))).toBe(true);
  });
  it("does not retry the same timeout when it occurs after the first catalog write",async()=>{
    vi.stubGlobal("fetch",vi.fn(async url=>({ok:true,json:async()=>String(url).includes("open-vsx.org")?{extensions:[]}:{results:[{extensions:[{extensionName:"fixture",publisher:{publisherName:"publisher"},versions:[{version:"1.0.0"}]}]}]}})));
    h.query.mockImplementation(async sql=>{if(sql.startsWith("INSERT")&&sql.includes('"extensions"'))throw timeout();return remainingQueries(sql);});
    await expect(import("./refresh-catalog.mjs")).rejects.toMatchObject({code:"XX000"});
    expect(activeReads()).toHaveLength(1);expect(h.sleep).not.toHaveBeenCalled();
    expect(writes().filter(([sql])=>sql.includes('"registry_refreshes"'))).toHaveLength(1);
    expect(writes().filter(([sql])=>sql.includes('"extensions"'))).toHaveLength(1);
    expect(writes().filter(([sql])=>sql.includes('"scan_jobs"'))).toHaveLength(0);
    expect(h.pools[0].totalCount).toBe(h.pools[0].idleCount);expect(h.pools[0].waitingCount).toBe(0);
    expect(h.clients.some(client=>client._ending)).toBe(true);
  });
  it("a later scan queue insert is never replayed by the initial-read retry",async()=>{
    vi.stubEnv("CATALOG_BULK_SCAN_ENABLED","true");
    vi.stubGlobal("fetch",vi.fn(async url=>({ok:true,json:async()=>String(url).includes("open-vsx.org")?{extensions:[]}:{results:[{extensions:[{extensionName:"fixture",publisher:{publisherName:"publisher"},versions:[{version:"1.0.0"}]}]}]}})));
    h.query.mockImplementation(async sql=>{
      if(sql.includes('"scan_publication_releases"'))return {rows:[{id:"active",scanner_build:"a".repeat(40),accuracy_gate_corpus_id:"c",accuracy_gate_corpus_version:"v",accuracy_gate_sha256:"b".repeat(64)}]};
      if(sql.startsWith("INSERT")&&sql.includes('"scan_jobs"'))throw timeout();
      return remainingQueries(sql);
    });
    // Existing queue handling skips a failed insertion. The new startup
    // retry must not wrap or change this path.
    await import("./refresh-catalog.mjs");
    expect(activeReads()).toHaveLength(1);expect(h.sleep).not.toHaveBeenCalled();
    expect(writes().filter(([sql])=>sql.includes('"scan_jobs"'))).toHaveLength(1);
    expect(writes().filter(([sql])=>sql.startsWith("INSERT")&&sql.includes('"registry_refreshes"'))).toHaveLength(1);
  });

});

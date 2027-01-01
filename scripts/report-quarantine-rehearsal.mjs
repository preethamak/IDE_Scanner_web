import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { compactCloudflareBundle } from "./report-compaction-v1.mjs";
import { parseFreshProviderRequest, parseScanAttempt } from "../lib/scanAttemptFence";
import { publicCanonicalError } from "../lib/publicCanonicalContract";

// Inactive fixture projection of the existing report-writer contract. All
// input bytes are synthetic/local; nothing here grants provenance or publish.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 64 * 1024;
const sha = v => createHash("sha256").update(v).digest("hex");
const object = v => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.exec(v)?.[0] === v;
const fail = reason => ({ok:false,reason});
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const exactBytes = (actual, expected, limit) => actual instanceof Uint8Array &&
  actual.byteLength > 0 && actual.byteLength <= limit && Buffer.from(actual).equals(expected);

// Strictly reject duplicate key spellings rather than rely on a parser's
// last-one-wins semantics. JSON.parse checks grammar before bounded lexing.
function parseUniqueJson(bytes) {
  const raw = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  const parsed = JSON.parse(raw), stack = [];
  for (let i=0;i<raw.length;i++) {
    const ch=raw[i];
    if (ch==="{" || ch==="[") {
      stack.push(ch==="{"?new Set():null);
      if (stack.length>64) throw new Error("callback-depth");
    } else if (ch==="}" || ch==="]") stack.pop();
    else if (ch==='"') {
      const start=i++;
      for (;i<raw.length;i++) {
        if (raw[i]==="\\") { i++; continue; }
        if (raw[i]==='"') break;
      }
      let after=i+1;
      while (after<raw.length && /[ \t\r\n]/.test(raw[after])) after++;
      if (raw[after]===":") {
        const key=JSON.parse(raw.slice(start,i+1)), keys=stack.at(-1);
        if (!keys || keys.has(key)) throw new Error("duplicate-key");
        keys.add(key);
      }
    }
  }
  return parsed;
}

export function deriveQuarantineProjection({ receipt, callbackBytes, contentEncoding, scanPurpose, readback }={}) {
  try {
    const b=receipt.binding, wanted=b.provider_request;
    if (!["public_intelligence","benchmark"].includes(scanPurpose)) return fail("purpose-mismatch");
    // Same authenticated *wire bytes* used for receipt digest and parsing.
    if (!Buffer.isBuffer(callbackBytes) || callbackBytes.length<1 || callbackBytes.length>MAX_BYTES ||
        sha(callbackBytes)!==b.callback_sha256 || !["identity","gzip"].includes(contentEncoding)) return fail("callback-readback-mismatch");
    const decoded=contentEncoding==="gzip" ? gunzipSync(callbackBytes,{maxOutputLength:MAX_BYTES}) : callbackBytes;
    if (!decoded.length || decoded.length>MAX_BYTES) return fail("callback-payload-invalid");
    const payload=parseUniqueJson(decoded);
    if (!exact(payload,["job_id","scan_generation","scan_attempt","provider_request","bundle"]) ||
        payload.job_id!==b.job_id || payload.scan_generation!==b.scan_generation ||
        !same(parseFreshProviderRequest(payload.provider_request),wanted) ||
        !same(parseScanAttempt(payload.scan_attempt),b.attempt)) return fail("callback-binding-mismatch");
    const bundle=payload.bundle;
    if (!object(bundle) || !object(bundle.metadata)) return fail("callback-payload-invalid");
    // Writer and compactor preserve object-form map keys. Reject keys that
    // could independently select a different extension downstream.
    if (object(bundle.extensions) && !exact(bundle.extensions,[wanted.extension_id])) return fail("report-identity-mismatch");
    const entries=Array.isArray(bundle.extensions) ? bundle.extensions
      : object(bundle.extensions) ? Object.values(bundle.extensions) : [];
    if (entries.length!==1 || !object(entries[0])) return fail("report-identity-mismatch");
    const detail=entries[0], identity=detail.artifact_identity;
    if (!object(identity) || identity.registry!==wanted.registry || identity.extension_id!==wanted.extension_id ||
        identity.version!==wanted.version || identity.target_platform!==wanted.target_platform || identity.sha256!==b.artifact_sha256 ||
        (Object.hasOwn(detail,"extension_id") && detail.extension_id!==wanted.extension_id) ||
        (Object.hasOwn(detail,"version") && detail.version!==wanted.version) ||
        (Object.hasOwn(detail,"artifact_sha256") && detail.artifact_sha256!==b.artifact_sha256) ||
        (Object.hasOwn(detail,"source") && detail.source!==wanted.registry) ||
        (Object.hasOwn(detail,"registry") && detail.registry!==wanted.registry) ||
        (Object.hasOwn(detail,"target_platform") && detail.target_platform!==wanted.target_platform)) return fail("report-identity-mismatch");
    const canonical=publicCanonicalError(true,String(bundle.metadata.schema_version||"").trim(),detail,bundle.metadata,
      b.attempt.scanner_build,wanted.extension_id,wanted.version);
    if (canonical || detail.analysis_status!=="complete" || !["allow","review","block"].includes(detail.decision))
      return fail("canonical-report-rejected");

    // The server-owned purpose drives the same compaction used by the existing
    // writer/prepared object protocol. Never derive a pointer from a scanner
    // supplied digest or path; verify every raw object byte after readback.
    const compacted=compactCloudflareBundle(bundle,scanPurpose);
    const reportBytes=Buffer.from(JSON.stringify(compacted.bundle),"utf8");
    if (!exact(readback,["storage_generation","report","previews"]) || !uuid(readback.storage_generation) ||
        !exactBytes(readback.report,reportBytes,MAX_BYTES) || !Array.isArray(readback.previews) ||
        readback.previews.length!==compacted.previews.length) return fail("report-readback-mismatch");
    const previews=[], paths=new Set();
    for (const [ordinal,preview] of compacted.previews.entries()) {
      const actual=readback.previews[ordinal];
      const bytes=Buffer.from(JSON.stringify(preview.content),"utf8");
      if (paths.has(preview.path) || !exact(actual,["path","bytes"]) || actual.path!==preview.path ||
          !exactBytes(actual.bytes,bytes,MAX_PREVIEW_BYTES)) return fail("preview-readback-mismatch");
      paths.add(preview.path);
      previews.push({ordinal,path:preview.path,content_sha256:preview.content_sha256,
        object_payload_sha256:sha(bytes),object_payload_bytes:bytes.length,truncated:preview.truncated?1:0});
    }
    return {ok:true,projection:{evidence_id:receipt.evidence_id,scan_generation:b.scan_generation,
      storage_generation:readback.storage_generation,job_id:b.job_id,attempt_count:b.attempt.attempt_count,
      registry:wanted.registry,extension_id:wanted.extension_id,version:wanted.version,target_platform:wanted.target_platform,
      scan_purpose:scanPurpose,artifact_sha256:b.artifact_sha256,callback_sha256:b.callback_sha256,
      report_payload_sha256:sha(reportBytes),report_payload_bytes:reportBytes.length,preview_count:previews.length},previews};
  } catch { return fail("callback-payload-invalid"); }
}

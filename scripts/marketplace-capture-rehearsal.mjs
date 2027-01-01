import { createHash } from "node:crypto";

// Inactive offline verifier. It deliberately does not fetch, extract, sign,
// authorize storage, or accept any scanner-provided "original" boolean.
const QUERY_URL = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.1-preview.1";
const VSIX = "Microsoft.VisualStudio.Services.VSIXPackage";
export const MARKETPLACE_CAPTURE_DOMAIN = "abscissa:offline-marketplace-capture:v1\n";
const MAX_METADATA = 2 * 1024 * 1024;
const MAX_ARTIFACT = 512 * 1024 * 1024;
const MAX_AGE_MS = 15 * 60 * 1000;
const PLATFORMS = new Set(["win32-x64","win32-ia32","win32-arm64","linux-x64","linux-arm64","linux-armhf",
  "alpine-x64","alpine-arm64","darwin-x64","darwin-arm64","web"]);
const text = (v, re) => typeof v === "string" && re.exec(v)?.[0] === v;
const digest = v => text(v, /^[a-f0-9]{64}$/);
const uuid = v => text(v, /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/) &&
  v.toLowerCase() !== "00000000-0000-0000-0000-000000000000";
const object = v => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const sha256 = value => createHash("sha256").update(value).digest("hex");
const validUtc = v => text(v,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,19)===v.slice(0,19);

const instant = v => {
  if (!text(v,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)) return null;
  const ms=Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString()===v?ms:null;
};

function parseSlot(request) {
  if (!exact(request, ["extension_id","version","registry","target_platform"]) ||
      !text(request.extension_id, /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/) || request.extension_id.length > 200 ||
      !text(request.version, /^[0-9][0-9A-Za-z.+-]{0,79}$/) ||
      !["vs-marketplace","openvsx"].includes(request.registry) ||
      !(request.target_platform === "universal" || PLATFORMS.has(request.target_platform))) return null;
  if (request.registry === "openvsx" && request.target_platform !== "universal") return null;
  return {extension_id:request.extension_id,version:request.version,registry:request.registry,target_platform:request.target_platform};
}

// Canonical request body is built from the persisted slot rather than from
// captured metadata or scanner-supplied URLs. 1|2|128 selects all versions,
// files and asset URI (not IncludeLatestVersionOnly).
export function marketplaceRehearsalQuery(providerRequest) {
  const slot = parseSlot(providerRequest);
  if (!slot || slot.registry !== "vs-marketplace") return null;
  return { method:"POST", url:QUERY_URL, body:JSON.stringify({
    filters:[{criteria:[{filterType:7,value:slot.extension_id},{filterType:8,value:"Microsoft.VisualStudio.Code"}],
      pageNumber:1,pageSize:1,sortBy:0,sortOrder:0}],assetTypes:[],flags:131
  }) };
}

// JSON.parse validates grammar, then a bounded lexical pass rejects duplicate
// object members (including escaped spellings) and excessively deep input.
// Otherwise different parsers can disagree about the selected listing/slot.
export function parseUniqueCapturedJson(bytes, maxBytes=MAX_METADATA) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxBytes) throw new Error("metadata-size");
  const raw = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  const parsed = JSON.parse(raw);
  const stack = [];
  for (let i=0;i<raw.length;i++) {
    const ch=raw[i];
    if (ch==="{" || ch==="[") {
      stack.push(ch==="{"?new Set():null);
      if (stack.length>64) throw new Error("metadata-depth");
    } else if (ch==="}" || ch==="]") {
      stack.pop();
    } else if (ch==='"') {
      const start=i++;
      for (;i<raw.length;i++) {
        if (raw[i]==="\\") { i++; continue; }
        if (raw[i]==='"') break;
      }
      let after=i+1;
      while (after<raw.length && /[ \t\r\n]/.test(raw[after])) after++;
      if (raw[after]===":") {
        const key=JSON.parse(raw.slice(start,i+1));
        const keys=stack.at(-1);
        if (!keys || keys.has(key)) throw new Error("duplicate-key");
        keys.add(key);
      }
    }
  }
  return parsed;
}

function captureMatches(capture, method, url, requestBody, maxBytes, allowedTypes) {
  return exact(capture, ["method","request_url","request_body","response_url","redirects","status","content_type",
    "content_encoding","content_length","body","started_at","completed_at"]) &&
    capture.method===method && capture.request_url===url && capture.request_body===requestBody &&
    capture.response_url===url && Array.isArray(capture.redirects) && capture.redirects.length===0 &&
    capture.status===200 && allowedTypes.includes(capture.content_type) &&
    capture.content_encoding==="identity" && Buffer.isBuffer(capture.body) &&
    capture.body.length>=1 && capture.body.length<=maxBytes && capture.content_length===capture.body.length;
}

const flagsOf = row => typeof row.flags === "string" ? row.flags.split(",").map(f=>f.trim().toLowerCase()) : [];
function unavailable(row) {
  if (row.flags !== undefined && typeof row.flags !== "string") return true;
  const flags = flagsOf(row);
  return row.blocking != null || flags.some(f=>["blocked","private","unpublished"].includes(f));
}

function selectSlot(parsed, slot) {
  if (!object(parsed) || !Array.isArray(parsed.results) || parsed.results.length!==1) return null;
  const extensions=parsed.results[0]?.extensions;
  if (!Array.isArray(extensions) || extensions.length!==1) return null;
  const ext=extensions[0];
  if (!object(ext) || !object(ext.publisher) || unavailable(ext) || !flagsOf(ext).includes("public") ||
      !text(ext.publisher.publisherName,/^[A-Za-z0-9][A-Za-z0-9-]*$/) ||
      !text(ext.extensionName,/^[A-Za-z0-9][A-Za-z0-9-]*$/) ||
      (ext.publisher.publisherName+"."+ext.extensionName).toLowerCase()!==slot.extension_id ||
      !uuid(ext.extensionId) || !uuid(ext.publisher.publisherId) ||
      !Array.isArray(ext.versions) || !ext.versions.every(object)) return null;
  const publisher=ext.publisher.publisherName, name=ext.extensionName;
  const sameVersion=ext.versions.filter(v=>v.version===slot.version);
  // Marketplace omits (or returns null for) an unconstrained package. Never
  // reinterpret an unknown explicit target as the universal variant.
  const platform=v=>v.targetPlatform==null?"universal":PLATFORMS.has(v.targetPlatform)?v.targetPlatform:null;
  if (sameVersion.some(v=>platform(v)===null)) return null;
  const candidates=sameVersion.filter(v=>platform(v)===slot.target_platform);
  if (candidates.length!==1) return null;
  const v=candidates[0];
  if (unavailable(v) || !validUtc(v.lastUpdated) ||
      !Array.isArray(v.files) || !v.files.every(object)) return null;
  const packageFiles=v.files.filter(f=>f.assetType===VSIX);
  if (packageFiles.length!==1 || typeof packageFiles[0].source!=="string" ||
      packageFiles[0].source.length<1 || packageFiles[0].source.length>2048) return null;

  // Deliberately support just the known exact fallback shape. Never use the
  // metadata file source URL, CDN URL, explicit redirect=true, or an unknown
  // redirect. A real transport adapter must prove any additional route.
  const fallback="https://"+publisher.toLowerCase()+".gallery.vsassets.io/_apis/public/gallery/publisher/"+
    publisher+"/extension/"+name+"/"+slot.version+"/assetbyname";
  if (v.fallbackAssetUri!==fallback) return null;
  const download_url=fallback+"/"+VSIX+(slot.target_platform==="universal"?"":"?targetPlatform="+slot.target_platform);
  return {listing_id:ext.extensionId.toLowerCase(),publisher_id:ext.publisher.publisherId.toLowerCase(),
    publisher,name,version:v.version,target_platform:slot.target_platform,last_updated:v.lastUpdated,download_url};
}

function failure(reason) {
  return {matched:false,reason,integrityEvidence:null,registry_integrity_sha256:null,
    provenanceVerified:false,activationAuthorized:false};
}

/**
 * Accept only an independently captured before/query, exact download, and
 * after/query transcript with the same listing/version/variant and source.
 * Input capture is NOT authenticated by this function. A match is structural
 * and byte agreement, NOT proof of registry origin, archive identity, or
 * independence. No production imports or storage changes are authorized.
 */
export function rehearseMarketplaceCapture({providerRequest, expectedArtifact, before, download, after, claimedAt, now}={}) {
  try {
    const slot=parseSlot(providerRequest);
    if (!slot) return failure("invalid-slot");
    if (slot.registry!=="vs-marketplace") return failure("openvsx-listing-identity-unresolved");
    if (!exact(expectedArtifact,["artifact_sha256","artifact_bytes"]) || !digest(expectedArtifact.artifact_sha256) ||
        !Number.isSafeInteger(expectedArtifact.artifact_bytes) || expectedArtifact.artifact_bytes<1 ||
        expectedArtifact.artifact_bytes>MAX_ARTIFACT) return failure("invalid-artifact-expectation");
    const query=marketplaceRehearsalQuery(slot);
    const metadataTypes=["application/json","application/json; charset=utf-8","application/json; charset=UTF-8"];
    if (!captureMatches(before,query.method,query.url,query.body,MAX_METADATA,metadataTypes) ||
        !captureMatches(after,query.method,query.url,query.body,MAX_METADATA,metadataTypes)) return failure("metadata-transport-mismatch");
    const selected=selectSlot(parseUniqueCapturedJson(before.body),slot);
    const checked=selectSlot(parseUniqueCapturedJson(after.body),slot);
    if (!selected || !checked) return failure("listing-slot-unresolved");
    if (JSON.stringify(selected)!==JSON.stringify(checked)) return failure("listing-slot-changed");
    if (!captureMatches(download,"GET",selected.download_url,null,MAX_ARTIFACT,
        ["application/octet-stream","application/zip","application/vsix","application/x-zip-compressed"])) return failure("artifact-transport-mismatch");
    const times=[claimedAt,before.started_at,before.completed_at,download.started_at,download.completed_at,
      after.started_at,after.completed_at,now].map(instant);
    if (times.some(v=>v===null) || times.some((v,i)=>i>0 && v<times[i-1]) ||
        times[1]===times[2] || times[3]===times[4] || times[5]===times[6] ||
        times[7]-times[1]>MAX_AGE_MS) return failure("stale-or-unordered-capture");
    const artifact_sha256=sha256(download.body);
    if (download.body.length!==expectedArtifact.artifact_bytes ||
        artifact_sha256!==expectedArtifact.artifact_sha256) return failure("artifact-mismatch");

    const integrityEvidence={schema_version:1,provider_request:slot,listing:selected,
      query_url:query.url,query_body_sha256:sha256(query.body),before_metadata_sha256:sha256(before.body),
      after_metadata_sha256:sha256(after.body),artifact_sha256,artifact_bytes:download.body.length,
      claimed_at:claimedAt,before_started_at:before.started_at,before_completed_at:before.completed_at,
      download_started_at:download.started_at,download_completed_at:download.completed_at,
      after_started_at:after.started_at,observed_at:after.completed_at};
    return {matched:true,reason:"matched-capture",integrityEvidence,
      registry_integrity_sha256:sha256(MARKETPLACE_CAPTURE_DOMAIN+JSON.stringify(integrityEvidence)),
      provenanceVerified:false,activationAuthorized:false};
  } catch {
    return failure("invalid-capture");
  }
}

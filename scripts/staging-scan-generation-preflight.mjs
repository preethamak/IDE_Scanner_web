import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const mode = "offline-staging-scan-generation-v1";
const target = { branch: "staging", worker: "abscissa-web-staging", origin: "https://testui.abscissa.dev" };
const names = {
  current: "abscissa-scan-data-staging-v2",
  previous: "abscissa-scan-data-staging",
  legacy: "abscissa-scan-data-staging-legacy",
};
const expectedProductionNames = {
  ABSCISSA_SCAN_DATA: "abscissa-scan-data",
  ABSCISSA_LEGACY_SCAN_DATA: "abscissa-registry",
  ABSCISSA_REGISTRY: "abscissa-public-catalog-staging",
  ABSCISSA_AGENT_DATA: "abscissa-agent-production",
};
const workflowPaths = {
  recover: ".github/workflows/recover-publication-cohort.yml",
  promote: ".github/workflows/promote-publication.yml",
  catalog: ".github/workflows/catalog-refresh.yml",
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class PreflightError extends Error {}
function fail(message) { throw new PreflightError(message); }
function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}
function validId(id) { return typeof id === "string" && uuidPattern.test(id); }
function allDistinct(values) { return new Set(values).size === values.length; }
function matchesAll(source, pattern, count, expected) {
  const found = [...source.matchAll(pattern)];
  return found.length === count && found.every(match => match[1].trim() === expected);
}

// Check only the explicit scan-writer declarations in the current checked-in
// production workflows. A changed declaration, extra declaration or switch
// to a variable is deliberately not accepted by this version of the rehearsal.
function verifyProductionWriterDeclarations(workflows, writer) {
  if (!exactKeys(workflows, Object.keys(workflowPaths)) ||
      Object.values(workflows).some(source => typeof source !== "string")) {
    fail("Missing production workflow source metadata.");
  }
  const targetVariable = /^\s*CLOUDFLARE_SCAN_DATABASE:\s*([^\r\n]+)$/gm;
  if (!matchesAll(workflows.recover, targetVariable, 2, writer) ||
      !matchesAll(workflows.recover, /^\s*database=([^\r\n]+)$/gm, 1, writer) ||
      !matchesAll(workflows.promote, targetVariable, 5, writer) ||
      !matchesAll(workflows.recover, /^\s*--ref\s+(\S+)\s+\\/gm, 2, "main") ||
      !matchesAll(workflows.promote, /^\s*--ref\s+(\S+)\s+\\/gm, 2, "main") ||
      !matchesAll(workflows.catalog, targetVariable, 1, writer) ||
      !matchesAll(workflows.catalog, /^\s*npx wrangler d1 execute\s+(\S+)\s+--remote --json \\/gm, 1, writer)) {
    fail("Production scan-writer declarations changed; review the new generation plan separately.");
  }
}

function blockedProductionResources(production) {
  const databases = production?.d1_databases;
  if (production?.name !== "abscissa-web-production" || !Array.isArray(databases) ||
      databases.length < Object.keys(expectedProductionNames).length ||
      databases.some(db => !db || !validId(db.database_id) ||
        typeof db.binding !== "string" || typeof db.database_name !== "string" ||
        (db.preview_database_id !== undefined && !validId(db.preview_database_id))) ||
      !allDistinct(databases.map(db => db.binding)) ||
      !allDistinct(databases.map(db => db.database_id)) ||
      !allDistinct(databases.map(db => db.database_name))) {
    fail("Missing or ambiguous checked-in production D1 metadata.");
  }
  for (const [binding, name] of Object.entries(expectedProductionNames)) {
    if (databases.find(db => db.binding === binding)?.database_name !== name) {
      fail("Production D1 binding declarations changed; review the new generation plan separately.");
    }
  }
  return {
    ids: new Set(databases.flatMap(db => [db.database_id, db.preview_database_id].filter(Boolean))),
    names: new Set(databases.map(db => db.database_name)),
  };
}

// Input contains operator-supplied metadata only, not secrets, live
// credentials, database contents or a deployable Wrangler configuration.
// Success proves local consistency, not that the IDs exist or are approved.
export function validateOfflineStagingGeneration(plan, production, workflows) {
  if (!exactKeys(plan, ["mode", "target", "existing_staging", "scan_generations"]) ||
      plan.mode !== mode || !exactKeys(plan.target, Object.keys(target)) ||
      Object.keys(target).some(key => plan.target[key] !== target[key])) {
    fail("Expected the explicit offline staging generation target.");
  }
  const baseline = plan.existing_staging;
  const roles = plan.scan_generations;
  if (!exactKeys(baseline, ["registry_id", "agent_id", "scan_data_id"]) ||
      !Object.values(baseline).every(validId) ||
      !allDistinct(Object.values(baseline)) ||
      !exactKeys(roles, Object.keys(names))) {
    fail("Expected distinct canonical staging metadata IDs and all three scan generations.");
  }
  for (const [role, name] of Object.entries(names)) {
    const database = roles[role];
    if (!exactKeys(database, ["database_id", "database_name"]) ||
        !validId(database.database_id) || database.database_name !== name) {
      fail("Scan generation names and canonical IDs must match the staging-only contract.");
    }
  }

  const { ids: productionIds, names: productionNames } = blockedProductionResources(production);
  verifyProductionWriterDeclarations(workflows, expectedProductionNames.ABSCISSA_SCAN_DATA);

  const scanIds = Object.keys(names).map(role => roles[role].database_id);
  const distinctResources = [baseline.registry_id, baseline.agent_id, ...scanIds];
  if (roles.previous.database_id !== baseline.scan_data_id ||
      !allDistinct(distinctResources)) {
    fail("Previous must match the existing staging scan writer; primary, archives, registry and agent must be distinct.");
  }
  if (distinctResources.some(id => productionIds.has(id)) ||
      Object.values(roles).some(db => productionNames.has(db.database_name))) {
    fail("Production D1 resources cannot be used in an isolated staging generation plan.");
  }

  // Deterministic across JSON key order; no raw database IDs or config values
  // are emitted. This digest is a planning receipt, not an activation token.
  const canonicalPlan = [
    mode, ...Object.values(target),
    baseline.registry_id, baseline.agent_id, baseline.scan_data_id,
    ...Object.keys(names).flatMap(role => [names[role], roles[role].database_id]),
  ];
  return {
    status: "OFFLINE_PLAN_VALID",
    activation_authorized: false,
    cloud_identity_verified: false,
    production_writer_declarations_verified: true,
    plan_sha256: createHash("sha256").update(JSON.stringify(canonicalPlan)).digest("hex"),
  };
}

export function runOfflineStagingGenerationCheck(args, readPlan, readRepository, parseProduction) {
  // The CLI is default-off and reads nothing until explicitly requested.
  if (args.length !== 1 || args[0] !== "--check") {
    fail("Use --check with a metadata-only staging plan on standard input.");
  }
  let plan;
  try { plan = JSON.parse(readPlan()); } catch { fail("Invalid staging plan JSON."); }
  const production = parseProduction(readRepository("wrangler.jsonc"));
  const workflows = Object.fromEntries(Object.entries(workflowPaths).map(
    ([key, path]) => [key, readRepository(path)]));
  return validateOfflineStagingGeneration(plan, production, workflows);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const ts = (await import("typescript")).default;
    const result = runOfflineStagingGenerationCheck(
      process.argv.slice(2),
      () => readFileSync(0, "utf8"),
      path => readFileSync(new URL("../" + path, import.meta.url), "utf8"),
      source => {
        const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
        if (parsed.error) fail("Could not read checked-in production metadata.");
        return parsed.config;
      },
    );
    console.log(JSON.stringify(result));
  } catch (error) {
    // All validation failures use fixed messages; malformed JSON is not
    // echoed. Avoid printing stack/source data or arbitrary provider errors.
    console.error(error instanceof PreflightError ? error.message : "Offline staging generation check failed.");
    process.exitCode = 1;
  }
}

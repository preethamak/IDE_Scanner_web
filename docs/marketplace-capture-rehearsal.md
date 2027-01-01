# Marketplace exact acquisition capture rehearsal (inactive)

The fresh provider job sidecar and callback gate (#248/#250/#252) do not establish
artifact provenance. #253 authenticates an independent authority's signed receipt
but does not independently recompute its registry-integrity evidence digest.
This offline module exercises one strict Marketplace capture format to make that
missing boundary explicit. It has **no network client**, no route import, no key,
no hosted binding, no database write and no publication activation.

## Expected inputs and fail-closed scope

- The immutable requested provider, lower-case extension ID, concrete version and
  exact package platform come from the persisted claim. A deliberately narrow
  DNS-safe publisher/name subset and recognized target platform list are used.
- The independent transport must capture the exact public Gallery extension-name
  query (flags 1|2|128: all versions, files and asset URI), exact package GET, and
  repeat the same query. No arbitrary caller URL, fallback provider or latest
  version is allowed. The query response must contain exactly one listing with
  persistent extensionId and publisherId UUIDs, an affirmative public listing flag, and exactly one matching
  version/platform. An absent/null Marketplace platform means universal; an
  unknown explicit platform is not a wildcard.
- The selected version must declare exactly one VSIX asset type. Only the exact
  publisher-specific Gallery fallback route for that listing/version is accepted;
  the file's source field and CDN URI do not choose the download route. All
  redirects (including same-origin) and unrecognized routes return unavailable.
  This is intentionally stricter than ordinary Marketplace downloads, so supported
  coverage cannot be inferred from these fixtures.
- Both metadata observations must agree on the persistent listing/publisher IDs,
  exact slot, update time and download route. Duplicate JSON keys, malformed UTF-8,
  ambiguous variants, blocked/private/unpublished rows and unknown shapes fail
  closed. Raw metadata is bounded to 2 MiB, package bytes to 512 MiB.
- Capture values are normalized by a future trusted transport: exact request and
  response URLs, method/body, status 200, observed content type, identity encoding,
  byte length and raw body, zero redirects, canonical UTC start/end timestamps.
  These three intervals must be strictly positive, ordered after claim and within
  15 minutes of the independently supplied clock. Missing length, unknown MIME,
  partial body or compression is rejected. No self-asserted original-artifact flag
  has any effect. The bytes themselves must match the authenticated callback's
  expected SHA-256 and byte count.

A match returns a canonical evidence projection and domain-separated
`registry_integrity_sha256`, computed from the selected slot, actual raw query
body hashes, actual package bytes/hash, and observed times. This would allow
independent storage/readback to compare the #253 signed receipt to the exact
evidence projection; nothing in this PR wires that comparison into a caller.

Open VSX's native exact version metadata model exposes namespace, name, version
and platform, but does not expose a persistent listing UUID. We deliberately
return `openvsx-listing-identity-unresolved` rather than invent a listing identity
from the bare name, use the Marketplace ID, or accept an unvalidated compatibility
endpoint. Upstream source confirms the compatibility UUID itself is unsuitable as an
immutable provider-native identity: LocalVSCodeService returns the mutable public
IDs, VSCodeIdService obtains IDs from the upstream gallery, and VSCodeIdUpdateService
refreshes/reassigns public IDs (including random replacement on collisions). The
same UUID can therefore mean different provider listings, and it can change
for one listing. A separate provider-native durable identity contract is needed;
compatibility/native field agreement alone cannot establish it.

Provider schema references:

- [VS Code raw Gallery extension/version/file fields and download route](https://github.com/microsoft/vscode/blob/main/src/vs/platform/extensionManagement/common/extensionGalleryService.ts)
- [VS Code query filter and flag definitions](https://github.com/microsoft/vscode/blob/main/src/vs/platform/extensionManagement/common/extensionGalleryManifestService.ts)
- [VSCE universal platform null/absence semantics](https://github.com/microsoft/vscode-vsce/blob/main/src/publish.ts)
- [Open VSX native Extension metadata fields](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/json/ExtensionJson.java)
- [Open VSX compatibility response public IDs](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/adapter/LocalVSCodeService.java)
- [Open VSX upstream public ID resolution](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/adapter/VSCodeIdService.java)
- [Open VSX public ID replacement/update policy](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/adapter/VSCodeIdUpdateService.java)

## Remaining gates

A captured transcript can be fabricated; this verifier authenticates **neither
transport nor independent operator**. It cannot prove network/TLS origin, a
complete actual response, archive identity/integrity, registry signature, an
atomic immutable observation, or a current signed authority state. The two
metadata reads only check selected-field continuity. The tests use synthetic
bytes which are deliberately not even a valid archive; their hash agreement is
not proof of an original registry artifact. No live metadata or binary downloads
were performed. Real provider response schemas and bounded transport/redirect
policy, independent principal/authority provisioning, archive identity and signed
integrity validation, receipt and evidence readback, atomic one-use receipt
persistence, and quarantine/publication validation remain required. Even an
exact capture match returns `provenanceVerified:false` and
`activationAuthorized:false`. #252 continues refusing all fresh successes.

Run `npx vitest run scripts/marketplace-capture-rehearsal.test.mjs` under repository
Node 22. Fixtures exercise exact matches, duplicate metadata, wrong identities
and platforms, URL/redirect/transport failures, time and byte mismatch, and
deterministic evidence digest. Local Node 26 executed all 52 identical
assertion bodies using node:test in an in-memory harness; exact Vitest/Web CI
is separate.

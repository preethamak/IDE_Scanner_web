# Native provider capture → independent receipt boundary (inactive)

This adapter closes the **binding** gap between the existing acquisition fixtures, without authorizing acquisition or publication.

| Input | Required source | Checked |
|---|---|---|
| Current claim | Persisted generation/job/attempt (#250) | Exact provider, version, platform and scanner build |
| Callback | Already authenticated wire bytes + authenticated scanner principal | Exact raw SHA-256, gzip/identity decoding, unique JSON keys, claimed job/generation/attempt/slot, one artifact identity and consistent hashes |
| Provider capture | Independently captured exact-release transcript (#258) | Same immutable Marketplace listing and publisher IDs, exact platform and bytes before/after; no redirects |
| Receipt | Pinned independent authority (#253) | Signature, derived listing ID, claim, attempt, callback SHA, actual artifact hash and bytes, exact capture digest and observation timestamp |
| Integrity readback | Evidence storage (#256 contract) | Exact domain-prefixed canonical bytes, not an opaque supplied digest or JSON reserialization |

Call `verifyNativeAcquisitionEvidence(...)` in `scripts/native-acquisition-evidence.mjs`. This is the integration boundary for a future independently authenticated acquisition service, not a route or CLI. The claim and authority are trusted server-side values, not scanner input. The authenticated callback context must come from the authentication boundary: the current shared callback HMAC alone is not proof of a separately authenticated scanner principal. The adapter recomputes the digest of the original compressed or uncompressed body and parses that same body. It does not accept top-level self-asserted provenance or prepared report objects. The scanner's artifact hash is an expectation, not proof of source.

The receipt's binding is reconstructed, not supplied by its signer or scanner. Marketplace evidence bytes use exactly `MARKETPLACE_CAPTURE_DOMAIN + JSON.stringify(integrityEvidence)`, including the domain prefix and UTF-8 encoding; their SHA-256 must be the signed value. An observation timestamp from a different instant is rejected even if the signature and freshness checks pass.

## Explicit fail-closed boundaries

- Marketplace capture is only structurally matched; fixture transport can lie about its origin and fixture bytes need not even be a valid VSIX. Even the signed matching fixture returns `reason: "provider-provenance-unverified"`, `receiptBound: true`, `provenanceVerified: false`, `activationAuthorized: false`, and `consumableEvidence: null`. **Never use receiptBound as permission to consume or publish.**
- Open VSX native metadata does not establish an immutable native listing ID here. Its VS Code compatibility IDs can be copied from Marketplace or changed by compatibility synchronization; see [the upstream identity analysis](marketplace-capture-rehearsal.md). A matching compatibility UUID is not sufficient. The adapter always returns `openvsx-native-identity-unavailable` for Open VSX.
- No trusted HTTP/TLS capture service, independent principal enrollment, archive identity/signature verification, actual provider-native Open VSX identity, storage authentication, or publication authority is configured by this PR. No keys, live requests, deployments, or scanner dispatches. A future implementation must establish those prerequisites, then perform atomic current-claim and one-use publication checks. The fresh success callback continues to be blocked by #252.

## Verification

Run `npx vitest run scripts/native-acquisition-evidence.test.mjs scripts/marketplace-capture-rehearsal.test.mjs`. Fixtures invoke the actual integration function and existing signature/capture functions. They cover exact native Marketplace UUID and platform binding; original wire body for gzip and identity; tampered callback, authority principal, capture, receipt and readback; independently signed but mismatched listing/digest/time; synthetic provenance self-assertions; and fail-closed Open VSX. Fixture keys are ephemeral, synthetic examples only.

# Independently signed acquisition receipt rehearsal (inactive)

The existing #248/#250 job sidecar fixes the requested provider/slot, #252
matches the authenticated scanner callback but rejects ALL fresh successful
writes, #241 validates manifest consistency, and #236 checks badge bindings.
None authenticate a separately acquired receipt. The existing latest-byte
observation hashes a trusted resolver's input, but cannot itself authenticate
that resolver. This module supplies only an offline signature and binding test.

The caller must eventually assemble the expected binding from the persisted
fresh sidecar and exact running attempt, independently resolved provider listing
identity, and already authenticated callback digest + native artifact byte count
and SHA-256. The listing ID is a provider-specific persistent identity; it must
come from provider-specific trusted resolution, never a guessed bare extension
ID or caller-supplied alias. No current deployed schema persists this new binding. This conservative rehearsal
requires the concrete marketplace version grammar rather than any alias.
An independent authority must acquire the exact provider listing/version/platform,
validate registry and archive identity and integrity, hash the bytes itself,
and sign the canonical receipt including its integrity-evidence digest.
The integrity digest here is still a signed assertion; a future adapter must
independently read back the precise evidence record and recompute that digest
before accepting any acquisition proof. In
particular an Open VSX universal claim cannot substitute a Marketplace package.
A trusted signer configuration must be loaded separately, pinning a canonical public Ed25519
SPKI PEM and SHA-256 (private PEM is rejected), registry scope, independent authority principal and authenticated
scanner principal, validity interval and revocation state. The configured
principal identities must be independently verified; a name comparison cannot
establish separate operators or actual independent network acquisition.

The test verifies domain-separated signature over exact canonical payload,
scope, exact job/generation/provider/listing/version/platform/digest/bytes/attempt
and callback digest, and coherent UTC observation/issue/expiration. Maximum age
is 15 minutes, observation after claim. No trust configuration is exposed to the
scanner, no private production keys exist here. Local ephemeral fixture keys are
not an authorized provider or an attestation of real network downloads.

A match proves signature agreement with the supplied independently loaded
configuration and expectations only. Even a matching receipt returns
`provenanceVerified:false` and `activationAuthorized:false`. Real key provisioning,
provider resolver, principal separation, revocation/authority readback, atomic
fresh claim and one-use receipt persistence, quarantine/readback and publication
validation remain open. No key creation/rotation or hosted writes are authorized;
no route imports this module and #252 still refuses all fresh successful storage.

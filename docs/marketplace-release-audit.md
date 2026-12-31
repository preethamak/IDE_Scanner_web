# Marketplace and release audit

## What was verified

- The live search returned only the VS Marketplace listing for `redhat.vscode-yaml`. The Open VSX API independently returned a listing for the same ID with its own icon, README, checksum and release list. Search treated the ID as globally unique and exited on the first exact match.
- Open VSX includes `latest` and `pre-release` aliases in its version metadata. Its README and checksum endpoints may redirect to `openvsx.eclipsecontent.org`, which was missing from the asset allowlist.
- The publication mirror grouped products by extension ID by overwriting each previous entry. Its catalogue and version builders also hardcoded VS Marketplace. A refresh could treat the generic Microsoft listing flag as a verified publisher badge.
- The regenerated mirror was dated December 12, but its newest completed scan was September 30. It still classified the exact Fabric8 Analytics artifact as a confirmed threat after the October 1 public correction. The report now carries that correction, and the detections page and RSS exclude the superseded scan ID. A replacement attested cohort is still needed.
- The canonical scanner in `preethamak/IDE_Scanner` validates the downloaded package's manifest ID and version, calculates its SHA-256 and stores the registry and target platform in the report's artifact identity. Deep Scan combines static evidence with bounded runtime observations when required. An exact-version scan can still fall back from VS Marketplace to Open VSX when the same version exists there.
- Website job storage and legacy monitoring currently identify requests by extension ID and version, with a target platform on canonical jobs. They cannot independently queue and follow both registries for a colliding ID.

## Changes in this PR

Search preserves source-specific entries and reports a degraded source. The publication mirror keeps historical release summaries, and profiles combine the current marketplace history with stored evidence from the same provider. Publisher badges and README sources use marketplace metadata. An Open VSX profile links a published report only if the exact package checksum matches.

The detections page and RSS share published review and block decisions with immutable report URLs. Use those URLs for research posts after an analyst validates the finding. Include the source, exact version, package hash, behavior observed and the response from the publisher or marketplace when available. A policy block by itself does not establish malicious intent.

## Remaining scanner work

Source-pinned requests require a coordinated website, database and scanner change. Carry registry, exact version and target platform from search through queueing, claims and runner acquisition. Include registry and artifact hash in result reuse and monitoring state, and verify publication lineage before migrating older reports. Validate the change against safe packages and the existing benchmark corpus before expanding the scheduled public cohort.

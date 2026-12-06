# Codex runtime image identity

Docker's classic image store returns an image configuration digest from image
inspection. Docker 29 with the containerd image store can return an OCI manifest
digest instead. A runtime built in CI can therefore load successfully while its
published configuration digest cannot be used as an image reference on x3.

The updater first inspects the published ID. If that reference does not exist,
it resolves the published image tag to a local immutable ID. When the IDs differ,
it streams a Docker save of that immutable ID, checks that its single image
manifest references the expected configuration, and hashes the configuration
bytes against the published digest. Metadata is bounded and nothing is extracted
to disk. A tag or matching CLI version alone never establishes image identity.

After verification and an empty-session UA probe, the updater persists the local
immutable ID. Existing sessions keep their images; accounts, gateway UA and
authorization mode are unchanged. Failure retains the previous runtime record.

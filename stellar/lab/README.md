# Soroban host lab — administrator pilot

This is the first standalone host executor for the future Studio gateway operation, not a web endpoint or a configured Studio command. It does not consume GitHub Actions minutes. No Docker access is granted to the Studio container or SSH PTY account. Do not call the runner from a general-purpose shell API.

## Requirements

- Linux with Python 3.10+, Git, local Docker at the standard socket and a trusted administrator.
- A trusted checkout of SplitLedger and the full approved contract commit.
- A locally available official Rust toolchain image (verify the registry, digest, architecture, Rust version and image provenance before approval). Use its immutable local image ID; the runner never pulls or uses a tag.
- 2304 MiB available RAM, 8 GiB free on the scratch and Docker filesystems, no concurrent deployment. This is a conservative preflight, not a storage quota or a guarantee that compilation fits; use a larger isolated lab if compilation exceeds limits.
- The first phase needs access to crates.io. It runs only Cargo's dependency fetch for the exact reviewed manifest, with a stub source and optional committed lockfile; it does not compile anything. Docker's default bridge is **not an egress allowlist**. Only use this pilot on a controlled host with an appropriate outbound policy; never permit access to sensitive private services. If that policy is absent, prepare/run on a separate lab machine instead. The second phase runs entirely offline.

## Run as an administrator

From a trusted checkout on the host (not the restricted Studio PTY), after reviewing this runner and approving the official local image:

```sh
git rev-parse HEAD
free -h
df -h /var/tmp /var/lib/docker
docker image inspect rust:bookworm --format '{{.Id}}'
```

If the approved image is absent, provision it through the administrator's normal image verification and import/pull process. Choose a current, SDK-compatible Rust image; the tag above is an example, not a pin. Use the verified full image ID from the inspection and the full approved commit (not a branch name):

```sh
python3 stellar/lab/run.py --repo "$PWD" \
  --commit ec393c51967dcceca5aac98483c1d890c500bc5b \
  --image-id YOUR_VERIFIED_SHA256_IMAGE_ID \
  --lock-output /root/splitledger-soroban.Cargo.lock
```

The lock output path must not exist; use a different path for retries. Copy its contents back for review and commit it alongside the contract before release. No signing keys, databases, Docker socket, host data, or deployment credentials are mounted in either container. Both phases use a non-root UID, a read-only container root, no Linux capabilities, no-new-privileges, 1 CPU, 1536 MiB RAM with no additional swap and 128 PIDs. Separate temporary source directories share only the Cargo dependency cache. Logs from Cargo stderr are visible; the test summary is printed after execution. The runner shares the existing Internal Lab lock to avoid parallel lab operations but does not lock Coolify deploys. A timeout triggers removal and an explicit cleanup check. A host crash or forced termination can still prevent cleanup; do not run again until any matching temporary container and directory have been reviewed.

Fetch is bounded to 10 minutes and test execution to 30 minutes; the actual duration depends on dependency downloads and compile performance. A successful report requires exactly 15 passing Rust tests, zero failures or skips, and confirmed container cleanup. The report identifies source hashes, release commit, image ID and lock hash. This is a native host unit-test gate only, not a WASM build, testnet deployment, audit or proof of settlement. SDK 30 WASM must be built separately using Stellar CLI 30 or later.

## Harness tests

```sh
python3 -m unittest discover -s stellar/lab -p 'test_*.py' -v
```

These test the executor's command construction, immutable image policy, count validation and cleanup behavior using mocked Docker calls. They do not run the Rust tests.

## Studio integration gate

After the host pilot passes, register one fixed Soroban operation in the Studio gateway with administrator-pinned source commit and verified image, authenticated superuser approval, shared lock, long-running progress, sanitized structured reporting and history. Do not accept arbitrary paths, Docker arguments, repository URLs, toolchain images or shell scripts from the UI. The web application must not own the Docker socket. No integration or production activation has been performed by this change.

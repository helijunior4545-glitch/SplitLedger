#!/usr/bin/env python3
"""Administrator-run, fixed Soroban unit-test executor. Never expose as a shell API."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time
import uuid

COMMIT = re.compile(r"[0-9a-f]{40}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
FILES = ("Cargo.toml", "src/lib.rs", "src/test.rs")
PREFIX = "stellar/contracts/guard/"
EXPECTED_TESTS = 15
MEMORY = 2304
DISK = 8 * 1024**3
UID = 65534
GID = 65534
DOCKER = ("/usr/bin/docker", "--host=unix:///var/run/docker.sock")
MANIFEST = b"""[package]
name = "splitledger-guard"
version = "0.2.0"
edition = "2021"
publish = false

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
soroban-sdk = "=30.0.0"

[dev-dependencies]
soroban-sdk = { version = "=30.0.0", features = ["testutils"] }

[profile.release]
opt-level = "z"
overflow-checks = true
debug = 0
strip = "symbols"
lto = true
codegen-units = 1
panic = "abort"
"""


def read_commit(repo, commit):
    if not COMMIT.fullmatch(commit):
        raise ValueError("full commit SHA required")
    def read(path):
        return subprocess.check_output(
            ["git", "-C", str(repo), "show", f"{commit}:{PREFIX}{path}"],
            timeout=15, stderr=subprocess.DEVNULL,
        )
    source = {path: read(path) for path in FILES}
    if source["Cargo.toml"] != MANIFEST:
        raise ValueError("manifest changed; administrator review required")
    # Distinguish missing file from other Git errors using the exact tree listing.
    tracked = subprocess.check_output(
        ["git", "-C", str(repo), "ls-tree", "--name-only", commit, "--", PREFIX + "Cargo.lock"],
        timeout=15, text=True,
    ).splitlines()
    if PREFIX + "Cargo.lock" in tracked:
        source["Cargo.lock"] = read("Cargo.lock")
    if any(len(data) > 2 * 1024**2 for data in source.values()):
        raise ValueError("source exceeds bound")
    return source


def preflight():
    available = next(int(line.split()[1]) // 1024
                     for line in Path("/proc/meminfo").read_text().splitlines()
                     if line.startswith("MemAvailable:"))
    if available < MEMORY:
        raise RuntimeError(f"requires {MEMORY} MiB available RAM; found {available}")
    docker_root = subprocess.check_output(
        [*DOCKER, "info", "--format", "{{.DockerRootDir}}"], text=True, timeout=15
    ).strip()
    for directory in ("/var/tmp", docker_root):
        if shutil.disk_usage(directory).free < DISK:
            raise RuntimeError(f"requires 8 GiB free at {directory}")


def container_args(name, image, work, phase, cache=None):
    if not IMAGE.fullmatch(image):
        raise ValueError("local immutable Rust image ID required")
    if phase not in ("fetch", "test"):
        raise ValueError("unknown phase")
    network = "bridge" if phase == "fetch" else "none"
    cmd = ("fetch", "--locked") if phase == "fetch" and (work / "Cargo.lock").exists() else (
        ("fetch",) if phase == "fetch" else ("test", "--offline", "--locked", "--lib", "--", "--test-threads=1"))
    return [*DOCKER, "run", "--name", name, "--pull=never",
            "--network", network, "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--pids-limit=128",
            "--cpus=1", "--memory=1536m", "--memory-swap=1536m",
            "--user", f"{UID}:{GID}", "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m",
            "--mount", f"type=bind,src={work},dst=/work",
            *([] if cache is None else ["--mount", f"type=bind,src={cache},dst=/work/cargo"]),
            "--workdir", "/work", "--env", "HOME=/work",
            "--env", "CARGO_HOME=/work/cargo", "--env", "CARGO_BUILD_JOBS=1",
            "--env", "CARGO_INCREMENTAL=0", "--env", "CARGO_PROFILE_DEV_DEBUG=0",
            "--env", "CARGO_PROFILE_TEST_DEBUG=0", "--env", "CARGO_TERM_COLOR=never",
            "--entrypoint", "/usr/local/cargo/bin/cargo",
            image, *cmd]


def phase_run(image, work, phase, cache=None):
    name = f"splitledger-soroban-{phase}-{uuid.uuid4().hex}"
    try:
        result = subprocess.run(container_args(name, image, work, phase, cache),
                                stdout=subprocess.PIPE if phase == "test" else None,
                                text=True, timeout=600 if phase == "fetch" else 1800, check=False)
        if phase == "fetch":
            return {"exit": result.returncode}
        print(result.stdout[-16000:], end="", flush=True)
        summaries = re.findall(r"^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out;", result.stdout, re.M)
        counts = tuple(map(int, summaries[0])) if len(summaries) == 1 else ()
        return {"exit": result.returncode, "counts": counts,
                "pass": result.returncode == 0 and counts == (EXPECTED_TESTS, 0, 0, 0, 0)}
    finally:
        # A failed CLI or timeout can leave the container alive. Never delete unrelated containers.
        subprocess.run([*DOCKER, "container", "rm", "-f", name],
                       capture_output=True, timeout=30, check=False)
        remaining = subprocess.check_output(
            [*DOCKER, "container", "ls", "-aq", "--filter", f"name=^/?{name}$"],
            timeout=15, text=True,
        ).strip()
        if remaining:
            raise RuntimeError(f"cleanup not confirmed: {name}")


def write_owned(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    os.chown(path, UID, GID)
    os.chown(path.parent, UID, GID)


def execute(repo, commit, image, lock_output=None):
    if os.geteuid() != 0:
        raise PermissionError("run only as a host administrator")
    if not IMAGE.fullmatch(image):
        raise ValueError("local immutable Rust image ID required")
    source = read_commit(repo, commit)
    started = time.monotonic()
    report = {"schema": "splitledger.soroban.lab.v1", "commit": commit,
              "image_id": image, "source_sha256": {p: hashlib.sha256(v).hexdigest()
                                                    for p, v in source.items()},
              "lock_committed": "Cargo.lock" in source, "status": "incomplete"}
    fd = os.open("/run/lojasnova-internal-lab.lock", os.O_RDWR | os.O_CREAT |
                 os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+b") as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            raise PermissionError("unsafe lab lock")
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        preflight()
        subprocess.run([*DOCKER, "image", "inspect", image], stdout=subprocess.DEVNULL,
                       check=True, timeout=15)
        with tempfile.TemporaryDirectory(prefix="splitledger-soroban-", dir="/var/tmp") as tmp:
            fetch, work, cache = (Path(tmp) / name for name in ("fetch", "test", "cache"))
            for directory in (fetch, work, cache, fetch / "cargo", work / "cargo"):
                directory.mkdir(mode=0o700)
                os.chown(directory, UID, GID)
            # The online stage cannot access the test source directory.
            write_owned(fetch / "Cargo.toml", MANIFEST)
            write_owned(fetch / "src/lib.rs", b"#![no_std]\n")
            for path, content in source.items():
                if path != "Cargo.lock":
                    write_owned(work / path, content)
            if "Cargo.lock" in source:
                write_owned(fetch / "Cargo.lock", source["Cargo.lock"])
            print("=== Fetch dependencies (no project code executed) ===", flush=True)
            report["fetch_exit"] = phase_run(image, fetch, "fetch", cache)["exit"]
            if report["fetch_exit"] == 0:
                fd = os.open(fetch / "Cargo.lock", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                with os.fdopen(fd, "rb") as lock_in:
                    if not stat.S_ISREG(os.fstat(lock_in.fileno()).st_mode):
                        raise ValueError("invalid generated lockfile")
                    lock_data = lock_in.read(2 * 1024**2 + 1)
                if len(lock_data) > 2 * 1024**2:
                    raise ValueError("lockfile exceeds bound")
                if "Cargo.lock" in source and lock_data != source["Cargo.lock"]:
                    raise ValueError("committed lockfile changed")
                write_owned(work / "Cargo.lock", lock_data)
                report["cargo_lock_sha256"] = hashlib.sha256(lock_data).hexdigest()
                if lock_output is not None:
                    fd = os.open(lock_output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                    with os.fdopen(fd, "wb") as out:
                        out.write(lock_data)
                preflight()
                print("=== Soroban tests (network disabled) ===", flush=True)
                result = phase_run(image, work, "test", cache)
                report["test_exit"] = result["exit"]
                report["test_counts"] = result["counts"]
                report["status"] = "passed" if result["pass"] else "failed"
            else:
                report["status"] = "fetch_failed"
        report["cleanup"] = "confirmed"
    report["duration_ms"] = int((time.monotonic() - started) * 1000)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--image-id", required=True)
    parser.add_argument("--lock-output", type=Path, help="optional new file for generated Cargo.lock")
    args = parser.parse_args()
    try:
        print(json.dumps(report := execute(args.repo, args.commit, args.image_id, args.lock_output), sort_keys=True))
        return 0 if report["status"] == "passed" else 1
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        print(json.dumps({"status": "incomplete", "error": str(exc)}))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

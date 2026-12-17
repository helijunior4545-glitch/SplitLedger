import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("runner", Path(__file__).with_name("run.py"))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
IMAGE = "sha256:" + "a" * 64


class RunnerTests(unittest.TestCase):
    def test_manifest_matches_reviewed_contract(self):
        self.assertEqual(runner.MANIFEST, (Path(__file__).parents[1] / "contracts/guard/Cargo.toml").read_bytes())

    def test_phase_policies(self):
        with tempfile.TemporaryDirectory() as temp:
            for phase, net in (("fetch", "bridge"), ("test", "none")):
                args = runner.container_args("fixed", IMAGE, Path(temp), phase)
                self.assertEqual(args[args.index("--network") + 1], net)
                for flag in ("--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pull=never"):
                    self.assertIn(flag, args)
                self.assertNotIn("/var/run/docker.sock", " ".join(args[4:]))
                self.assertIn("--memory=1536m", args)
                self.assertEqual(args[args.index("--user") + 1], "65534:65534")
                if phase == "test":
                    self.assertEqual(args[-6:], ["test", "--offline", "--locked", "--lib", "--", "--test-threads=1"])
            (Path(temp) / "Cargo.lock").touch()
            self.assertEqual(runner.container_args("fixed", IMAGE, Path(temp), "fetch")[-2:], ["fetch", "--locked"])

    def test_reject_mutable_image_and_arbitrary_operation(self):
        for image, phase in (("rust:latest", "test"), (IMAGE, "shell")):
            with self.assertRaises(ValueError):
                runner.container_args("fixed", image, Path("/var/tmp"), phase)

    def test_reject_branch_reference(self):
        with self.assertRaises(ValueError):
            runner.read_commit(Path("."), "main")

    def test_success_requires_exact_count(self):
        for count, outcome in ((15, True), (0, False), (14, False)):
            result = subprocess.CompletedProcess([], 0, stdout=f"test result: ok. {count} passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0s\n")
            removed = subprocess.CompletedProcess([], 0)
            with patch.object(runner.subprocess, "run", side_effect=[result, removed]), patch.object(runner.subprocess, "check_output", return_value=""):
                report = runner.phase_run(IMAGE, Path("/var/tmp"), "test")
                self.assertEqual(report["pass"], outcome)

    def test_timeout_still_removes_named_container(self):
        removed = subprocess.CompletedProcess([], 0)
        with patch.object(runner.subprocess, "run", side_effect=[subprocess.TimeoutExpired([], 1), removed]) as run, patch.object(runner.subprocess, "check_output", return_value=""):
            with self.assertRaises(subprocess.TimeoutExpired):
                runner.phase_run(IMAGE, Path("/var/tmp"), "test")
            self.assertEqual(run.call_args.args[0][2:5], ["container", "rm", "-f"])

    def test_cleanup_failure_blocks_report(self):
        result = subprocess.CompletedProcess([], 0)
        with patch.object(runner.subprocess, "run", side_effect=[result, result]), patch.object(runner.subprocess, "check_output", return_value="leftover"):
            with self.assertRaisesRegex(RuntimeError, "cleanup not confirmed"):
                runner.phase_run(IMAGE, Path("/var/tmp"), "fetch")


if __name__ == "__main__":
    unittest.main()

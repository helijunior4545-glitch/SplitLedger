"""Contract deployment shell orchestration tests with an entirely fake CLI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "contracts/guard/scripts/testnet-deploy.sh"
FAKE = '''#!/usr/bin/env python3
import json, os, sys
a=sys.argv[1:]
addresses={"treasury":"G"+"A"*55,"reviewer":"G"+"B"*55,"recipient":"G"+"C"*55}
asset="C"+"A"*55
contract="C"+"B"*55
if a[:2]==["keys","generate"]:
    assert "--network" in a and a[a.index("--network")+1]=="testnet"
    assert ("--fund" in a)==(a[2]=="treasury")
elif a[:2]==["keys","address"]:
    print(addresses[a[2]])
elif a[:3]==["contract","id","asset"]:
    assert a[a.index("--network")+1]=="testnet"
    print(asset)
elif a[:2]==["contract","deploy"]:
    assert a[a.index("--network")+1]=="testnet"
    assert a[a.index("--source")+1]=="treasury"
    with open("policy.json","w") as f: json.dump(json.loads(a[a.index("--config")+1]), f)
    print(contract)
elif a[:2]==["contract","invoke"]:
    assert a[a.index("--network")+1]=="testnet"
    if a[-1]=="decimals": print(7)
    elif a[-1]=="get_policy":
        with open("policy.json") as f: p=json.load(f)
        if os.environ.get("BAD_POLICY"): p["min_reserve"]="1"
        print(json.dumps(p))
    elif a[-1]=="next_nonce": print(0)
    else: raise AssertionError("unexpected invocation")
else: raise AssertionError("unexpected command")
'''

class TestnetDeployTests(unittest.TestCase):
    def run_pilot(self, bad=False):
        with tempfile.TemporaryDirectory() as root:
            root=Path(root)
            cli=root/"stellar"
            cli.write_text(FAKE)
            cli.chmod(0o700)
            wasm=root/"guard.wasm"
            wasm.write_bytes(b"test-only")
            output=root/"evidence.json"
            env={**os.environ,"PATH":str(root)+os.pathsep+os.environ["PATH"]}
            if bad: env["BAD_POLICY"]="1"
            result=subprocess.run(["bash", str(SCRIPT), str(wasm), str(output)], env=env,
                                  capture_output=True,text=True,timeout=15)
            if bad:
                self.assertNotEqual(result.returncode,0)
                self.assertFalse(output.exists())
            else:
                self.assertEqual(result.returncode,0,result.stderr)
                evidence=json.loads(output.read_text())
                self.assertEqual(evidence["network"],"testnet")
                self.assertTrue(evidence["policy_readback_verified"])
                self.assertFalse(evidence["payment_executed"])
                self.assertEqual(evidence["next_nonce"],0)

    def test_disposable_testnet_readback(self):
        self.run_pilot()

    def test_invalid_policy_never_creates_evidence(self):
        self.run_pilot(bad=True)

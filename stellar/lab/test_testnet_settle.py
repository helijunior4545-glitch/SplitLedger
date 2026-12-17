"""Test settlement orchestration with fake Stellar CLI and RPC, never the network."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "contracts/guard/scripts/testnet-settle.sh"
TREASURY = "G" + "A"*55
RECIPIENT = "G" + "B"*55
ASSET = "C" + "A"*55
CONTRACT = "C" + "B"*55
HASH = "a"*64

CLI = '''#!/usr/bin/env python3
import json, os, pathlib, sys
a=sys.argv[1:]; state=pathlib.Path("receipt.json")
if a[:2]==["keys","address"]:
    print("G"+("A" if a[2]=="treasury" else "B")*55);sys.exit()
assert a[:2]==["contract","invoke"] and a[a.index("--network")+1]=="testnet"
call=a[a.index("--")+1:]
if call[0]=="balance":
    assert "--send=no" in a
    print(100000000+ (10000000 if state.exists() else 0))
elif call[0]=="next_nonce":
    print(1 if state.exists() else 0)
elif call[0]=="get_receipt":
    assert "--send=no" in a
    r=json.loads(state.read_text())
    assert call[2]==r["reference"]
    if os.environ.get("BAD_RECEIPT"): r["amount"]="1"
    print(json.dumps(r))
elif call[0]=="execute":
    p=json.loads(call[2])
    assert type(p["nonce"]) is int
    assert type(p["amount"]) is str
    if "--send=yes" in a:
        assert not state.exists()
        r={k:p[k] for k in ("reference","recipient","asset","amount","nonce")}
        r.update(treasury="G"+"A"*55,treasury_after="999999999",reviewed=False,ledger=101)
        state.write_text(json.dumps(r))
        print(json.dumps(r))
        print("https://stellar.expert/explorer/testnet/tx/"+"a"*64,file=sys.stderr)
    else:
        assert "--send=no" in a and state.exists()
        if os.environ.get("BAD_REJECTION"): print("network unavailable",file=sys.stderr)
        else: print("Error(Contract, #"+("7" if p["nonce"]==0 else "9")+")",file=sys.stderr)
        sys.exit(1)
else: raise AssertionError(call)
'''
CURL = '''#!/usr/bin/env python3
import json,os,sys
a=sys.argv[1:]
assert a[-1]=="https://soroban-testnet.stellar.org"
request=json.loads(a[a.index("--data")+1]); method=request["method"]
if method=="getNetwork": result={"passphrase":"Test SDF Network ; September 2015"}
elif method=="getLatestLedger": result={"sequence":100,"metadataXdr":"A"*200000}
elif method=="getTransaction":
    assert request["params"]["hash"]=="a"*64
    result={"status":"FAILED" if os.environ.get("BAD_TX") else "SUCCESS","ledger":101,"resultMetaXdr":"A"*200000}
else: raise AssertionError(method)
print(json.dumps({"result":result}))
'''

class TestnetSettleTests(unittest.TestCase):
    def pilot(self, failure=None):
        with tempfile.TemporaryDirectory() as root:
            root=Path(root)
            for name,body in (("stellar",CLI),("curl",CURL)):
                file=root/name; file.write_text(body); file.chmod(0o700)
            out=root/"settlement.json"
            env={**os.environ,"PATH":str(root)+os.pathsep+os.environ["PATH"]}
            if failure: env[failure]="1"
            r=subprocess.run(["bash",str(SCRIPT),CONTRACT,ASSET,TREASURY,RECIPIENT,str(out)],
                             cwd=root,env=env,capture_output=True,text=True,timeout=15)
            if failure:
                self.assertNotEqual(r.returncode,0)
                self.assertFalse(out.exists())
            else:
                self.assertEqual(r.returncode,0,r.stderr)
                evidence=json.loads(out.read_text())
                self.assertEqual(evidence["transaction_hash"],HASH)
                self.assertEqual(int(evidence["recipient_balance_after"])-int(evidence["recipient_balance_before"]),10000000)
                self.assertTrue(evidence["duplicate_reference_simulation_rejected"])
                self.assertEqual(evidence["next_nonce"],1)

    def test_success(self): self.pilot()
    def test_unconfirmed_transaction(self): self.pilot("BAD_TX")
    def test_inconsistent_receipt(self): self.pilot("BAD_RECEIPT")
    def test_transport_failure_is_not_contract_rejection(self): self.pilot("BAD_REJECTION")

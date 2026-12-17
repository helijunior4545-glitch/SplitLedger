#!/usr/bin/env bash
# Called only inside testnet-deploy.sh's disposable identity workspace.
set -euo pipefail
umask 077
[ "$#" -eq 5 ] || exit 2
contract=$1
asset=$2
treasury=$3
recipient=$4
output=$5
[[ "$contract" =~ ^C[A-Z2-7]{55}$ && "$asset" =~ ^C[A-Z2-7]{55}$ ]]
[[ "$treasury" =~ ^G[A-Z2-7]{55}$ && "$recipient" =~ ^G[A-Z2-7]{55}$ ]]
[ "$(stellar keys address treasury)" = "$treasury" ]
[ "$(stellar keys address recipient)" = "$recipient" ]
[ ! -e "$output" ]
# The recipient is a funded, disposable testnet account. No real assets are used.
rpc() {
  curl --silent --show-error --fail --max-time 25 --retry 2 \
    -H 'Content-Type: application/json' --data "$1" https://soroban-testnet.stellar.org
}
rpc '{"jsonrpc":"2.0","id":1,"method":"getNetwork"}' > network.json
python3 - network.json <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))["result"]["passphrase"] == "Test SDF Network ; September 2015"
PY
invoke() {
  stellar contract invoke --id "$contract" --source treasury --network testnet "$@"
}
balance() {
  stellar contract invoke --id "$asset" --source treasury --network testnet --send=no -- balance --id "$recipient"
}
before=$(balance)
rpc '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' > ledger.json
reference=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
intent=$(python3 - ledger.json "$reference" "$recipient" "$asset" <<'PY'
import json,sys
ledger = json.load(open(sys.argv[1]))["result"]["sequence"]
assert isinstance(ledger,int) and 0 < ledger < 2**32-120
print(json.dumps(dict(reference=sys.argv[2],recipient=sys.argv[3],asset=sys.argv[4],
    amount="10000000",nonce="0",valid_until=ledger+120),separators=(",",":")))
PY
)
# Exactly one submitted positive payment; replay probes are simulation-only.
if ! receipt=$(invoke --send=yes -- execute --payment "$intent" 2>payment.log); then
  cat payment.log >&2
  exit 1
fi
cat payment.log >&2
hash=$(python3 - <<'PY'
import re,pathlib
s=pathlib.Path("payment.log").read_text()
hashes=set(re.findall(r"https://stellar\.expert/explorer/testnet/tx/([a-f0-9]{64})",s))
assert len(hashes)==1, "expected exactly one Testnet transaction URL"
print(hashes.pop())
PY
)
# Cross-check RPC final status rather than trusting just CLI exit.
rpc "$(python3 - "$hash" <<'PY'
import json,sys
print(json.dumps(dict(jsonrpc="2.0",id=1,method="getTransaction",params=dict(hash=sys.argv[1]))))
PY
)" > transaction.json
stored=$(invoke --send=no -- get_receipt --reference "$reference")
nonce=$(invoke --send=no -- next_nonce)
after=$(balance)
# Fail closed on unexpected network errors: require the exact contract errors.
reject() {
  local name=$1 code=$2 payment=$3 reason=$4
  if invoke --send=no -- execute --payment "$payment" >"$name.out" 2>"$name.err"; then
    echo "Unexpected accepted $name simulation" >&2
    exit 1
  fi
  cat "$name.err" >&2
  python3 - "$name.err" "$name.out" "$code" "$reason" <<'PY'
import pathlib,re,sys
log=pathlib.Path(sys.argv[1]).read_text()+pathlib.Path(sys.argv[2]).read_text()
code,reason=sys.argv[3:]
assert re.search(r"Error\(Contract,\s*#"+code+r"\)",log) or re.search(r"\b"+reason+r"\b",log), "expected contract rejection not observed"
PY
}
reject replay 7 "$intent" InvalidNonce
duplicate=$(python3 - "$intent" <<'PY'
import json,sys
p=json.loads(sys.argv[1]);p["nonce"]="1";print(json.dumps(p,separators=(",",":")))
PY
)
reject duplicate 9 "$duplicate" DuplicateReference
final_nonce=$(invoke --send=no -- next_nonce)
final_balance=$(balance)
python3 - "$output" "$contract" "$hash" transaction.json "$intent" "$receipt" "$stored" "$nonce" "$before" "$after" "$final_nonce" "$final_balance" "$treasury" <<'PY'
import json,sys
path,contract,tx_hash,raw_tx,raw_intent,raw_receipt,raw_stored,raw_nonce,raw_before,raw_after,raw_final_nonce,raw_final_balance,treasury=sys.argv[1:]
tx=json.load(open(raw_tx))["result"]
intent=json.loads(raw_intent)
receipt=json.loads(raw_receipt)
stored=json.loads(raw_stored)
assert tx["status"]=="SUCCESS", "transaction not confirmed"
assert receipt==stored, "stored receipt differs from execution result"
assert receipt["reference"].removeprefix("0x").lower()==intent["reference"]
assert receipt["recipient"]==intent["recipient"] and receipt["asset"]==intent["asset"]
assert receipt["treasury"]==treasury
assert int(receipt["amount"])==int(intent["amount"]) and int(receipt["nonce"])==0
assert receipt["reviewed"] is False and int(receipt["treasury_after"])>=100000000
assert int(receipt["ledger"])==int(tx["ledger"]) and int(receipt["ledger"])<=intent["valid_until"]
before,after=int(json.loads(raw_before)),int(json.loads(raw_after))
assert after-before==int(intent["amount"]), "beneficiary did not receive exact amount"
assert int(json.loads(raw_nonce))==int(json.loads(raw_final_nonce))==1
assert int(json.loads(raw_final_balance))==after
evidence=dict(schema="splitledger.testnet-settlement.v1",network="testnet",contract_id=contract,
    transaction_hash=tx_hash,transaction_status=tx["status"],ledger=tx["ledger"],
    intent=intent,receipt=receipt,recipient_balance_before=str(before),recipient_balance_after=str(after),
    next_nonce=1,receipt_readback_verified=True,replay_simulation_rejected=True,
    duplicate_reference_simulation_rejected=True,no_additional_payment=True)
with open(path,"x") as f: json.dump(evidence,f,indent=2);f.write("\n")
print(json.dumps(evidence,indent=2))
PY

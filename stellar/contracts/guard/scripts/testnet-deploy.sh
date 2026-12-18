#!/usr/bin/env bash
# Disposable testnet-only deployment and read-back. No real keys or funds.
set -euo pipefail
umask 077
if [ "$#" -lt 2 ] || [ "$#" -gt 4 ]; then
  echo "usage: testnet-deploy.sh WASM EVIDENCE_JSON [SETTLEMENT_JSON [DUAL_JSON]]" >&2
  exit 2
fi
script_dir=$(cd "$(dirname "$0")" && pwd)
wasm=$(realpath "$1")
output=$(realpath -m "$2")
[ -f "$wasm" ]
[ ! -e "$output" ]
settlement=""
if [ "$#" -ge 3 ]; then
  settlement=$(realpath -m "$3")
  [ ! -e "$settlement" ]
fi
dual=""
if [ "$#" -eq 4 ]; then
  dual=$(realpath -m "$4")
  [ ! -e "$dual" ]
  [ -x "${STELLAR_DUAL_PYTHON:?Missing isolated SDK interpreter}" ]
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export HOME="$work"
export XDG_CONFIG_HOME="$work/config"
mkdir -p "$XDG_CONFIG_HOME"
unset STELLAR_NETWORK STELLAR_RPC_URL STELLAR_RPC_HEADERS STELLAR_NETWORK_PASSPHRASE STELLAR_SECRET_KEY STELLAR_SOURCE_ACCOUNT
# Only the public test network, with newly generated one-use identities.
stellar keys generate treasury --network testnet --fund
if [ -n "$dual" ] || [ -n "${STELLAR_WORKFLOW_OUTPUT:-}" ] || [ -n "${STELLAR_IAM_OUTPUT:-}" ]; then
  stellar keys generate reviewer --network testnet --fund
else
  stellar keys generate reviewer --network testnet
fi
if [ -n "$settlement" ] || [ -n "${STELLAR_WORKFLOW_OUTPUT:-}" ] || [ -n "${STELLAR_IAM_OUTPUT:-}" ]; then
  stellar keys generate recipient --network testnet --fund
else
  stellar keys generate recipient --network testnet
fi
treasury=$(stellar keys address treasury)
reviewer=$(stellar keys address reviewer)
recipient=$(stellar keys address recipient)
asset=$(stellar contract id asset --asset native --network testnet)
config=$(python3 - "$treasury" "$reviewer" "$recipient" "$asset" <<'PY'
import json, re, sys
treasury, reviewer, recipient, asset = sys.argv[1:]
assert all(re.fullmatch(r"G[A-Z2-7]{55}", x) for x in (treasury, reviewer, recipient))
assert len({treasury, reviewer, recipient}) == 3
assert re.fullmatch(r"C[A-Z2-7]{55}", asset)
print(json.dumps(dict(treasury=treasury, reviewer=reviewer, asset=asset,
    recipients=[recipient], max_amount="1000000000", min_reserve="100000000",
    review_threshold="500000000"), separators=(",", ":")))
PY
)
# Native XLM SAC must already exist on Testnet. Fail closed if unavailable.
stellar contract invoke --id "$asset" --source treasury --network testnet -- decimals
contract=$(stellar contract deploy --wasm "$wasm" --source treasury --network testnet -- --config "$config")
[[ "$contract" =~ ^C[A-Z2-7]{55}$ ]]
echo "Testnet contract: $contract"
# Read persisted contract state without submitting any payment.
policy=$(stellar contract invoke --id "$contract" --source treasury --network testnet -- get_policy)
nonce=$(stellar contract invoke --id "$contract" --source treasury --network testnet -- next_nonce)
python3 - "$output" "$wasm" "$contract" "$config" "$policy" "$nonce" <<'PY'
import hashlib, json, pathlib, sys
path, wasm, contract, config, observed, nonce = sys.argv[1:]
expected = json.loads(config)
actual = json.loads(observed)
for field in ("max_amount", "min_reserve", "review_threshold"):
    actual[field] = str(actual[field])
assert actual == expected, "on-chain policy mismatch"
assert str(json.loads(nonce)) == "0", "initial nonce mismatch"
evidence = dict(schema="splitledger.testnet-deployment.v1", network="testnet",
    contract_id=contract, wasm_sha256=hashlib.sha256(pathlib.Path(wasm).read_bytes()).hexdigest(),
    policy=actual, next_nonce=0, policy_readback_verified=True, payment_executed=False)
with open(path, "x") as handle:
    json.dump(evidence, handle, indent=2)
    handle.write("\n")
print(json.dumps(evidence, indent=2))
PY

if [ -n "$settlement" ]; then
  bash "$script_dir/testnet-settle.sh" "$contract" "$asset" "$treasury" "$recipient" "$settlement"
fi

if [ -n "$dual" ]; then
  STELLAR_DISPOSABLE_TESTNET=1 "$STELLAR_DUAL_PYTHON" "$script_dir/testnet-dual.py" "$contract" "$asset" "$treasury" "$reviewer" "$recipient" "$dual"
fi


if [ -n "${STELLAR_WORKFLOW_OUTPUT:-}" ]; then
  STELLAR_DISPOSABLE_TESTNET=1 node "$script_dir/testnet-workflow.mjs" "$output" "$STELLAR_WORKFLOW_OUTPUT"
fi

if [ -n "${STELLAR_IAM_OUTPUT:-}" ]; then
  STELLAR_DISPOSABLE_TESTNET=1 node "$script_dir/testnet-iam.mjs" "$output" "$STELLAR_IAM_OUTPUT"
fi

"""One dual-authorized XLM settlement, ONLY in the disposable Testnet workspace."""
import copy
import json
import os
import re
import secrets
import subprocess
import sys
import time
from pathlib import Path

from stellar_sdk import Address, Keypair, Network, SorobanServer, TransactionBuilder, scval, xdr
from stellar_sdk.auth import authorize_entry
from stellar_sdk.soroban_rpc import AuthMode, GetTransactionStatus, SendTransactionStatus

RPC = "https://soroban-testnet.stellar.org"
NETWORK = Network.TESTNET_NETWORK_PASSPHRASE
AMOUNT = 500_000_000  # Exactly 50 XLM, the review threshold.
MAX_FEE = 50_000_000  # Five disposable Testnet XLM, fail closed.
CREDENTIAL = xdr.SorobanCredentialsType


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def cli(*args):
    # No secret is ever placed on the command line or echoed.
    return subprocess.run(["stellar", *args], check=True, capture_output=True,
                          text=True, timeout=60).stdout.strip()


def identity(name, expected):
    check(cli("keys", "address", name) == expected, "identity mismatch")
    key = Keypair.from_secret(cli("keys", "secret", name))
    check(key.public_key == expected, "private/public identity mismatch")
    return key


def invoke(contract, function, *args):
    return json.loads(cli("contract", "invoke", "--id", contract, "--source",
                          "treasury", "--network", "testnet", "--send=no",
                          "--", function, *args))


def payment_value(intent):
    return scval.to_map({
        scval.to_symbol("amount"): scval.to_int128(int(intent["amount"])),
        scval.to_symbol("asset"): scval.to_address(intent["asset"]),
        scval.to_symbol("nonce"): scval.to_uint64(intent["nonce"]),
        scval.to_symbol("recipient"): scval.to_address(intent["recipient"]),
        scval.to_symbol("reference"): scval.to_bytes(bytes.fromhex(intent["reference"])),
        scval.to_symbol("valid_until"): scval.to_uint32(intent["valid_until"]),
    })


def split_authorizations(operation, reviewer):
    """Require exactly source-account and independent reviewer authorization.
    Both root invocations must match the payment being signed.
    """
    source, review = [], []
    for entry in operation.auth:
        root = entry.root_invocation.function.contract_fn
        check(root is not None and root.to_xdr() == operation.host_function.invoke_contract.to_xdr(),
              "authorization root differs from exact payment invocation")
        credentials = entry.credentials
        if credentials.type == CREDENTIAL.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT:
            source.append(entry)
        elif credentials.type in (CREDENTIAL.SOROBAN_CREDENTIALS_ADDRESS,
                                   CREDENTIAL.SOROBAN_CREDENTIALS_ADDRESS_V2):
            data = credentials.address if credentials.type == CREDENTIAL.SOROBAN_CREDENTIALS_ADDRESS else credentials.address_v2
            check(data is not None and Address.from_xdr_sc_address(data.address).address == reviewer,
                  "unexpected authorization address")
            review.append(entry)
        else:
            raise RuntimeError("unexpected authorization credential type")
    check(len(source) == len(review) == 1, "expected one treasury and one reviewer authorization")
    return source[0], review[0]


def auth_failure(result):
    # A transport failure or ordinary contract failure is NOT an auth rejection.
    return bool(result.error and re.search(r"Error\(Auth,\s*(InvalidAction|InvalidInput)\)", result.error))


def run(contract, asset, treasury, reviewer, recipient, output):
    check(os.environ.get("STELLAR_DISPOSABLE_TESTNET") == "1", "not disposable workspace")
    check(all(re.fullmatch(r"G[A-Z2-7]{55}", a) for a in (treasury, reviewer, recipient))
          and len({treasury, reviewer, recipient}) == 3, "invalid identities")
    check(all(re.fullmatch(r"C[A-Z2-7]{55}", a) for a in (contract, asset)), "invalid contract")
    check(not output.exists(), "output already exists")
    treasurer = identity("treasury", treasury)
    approver = identity("reviewer", reviewer)
    check(cli("keys", "address", "recipient") == recipient, "recipient mismatch")
    policy = invoke(contract, "get_policy")
    check(policy["treasury"] == treasury and policy["reviewer"] == reviewer
          and policy["asset"] == asset and policy["recipients"] == [recipient]
          and int(policy["review_threshold"]) == AMOUNT
          and int(policy["max_amount"]) >= AMOUNT, "unexpected policy")
    def balance():
        return int(invoke(asset, "balance", "--id", recipient))
    nonce = int(invoke(contract, "next_nonce"))
    check(nonce == 1, "expected exactly one preceding payment")
    before = balance()
    with SorobanServer(RPC) as server:
        check(server.get_network().passphrase == NETWORK, "wrong RPC network")
        ledger = server.get_latest_ledger().sequence
        intent = dict(reference=secrets.token_hex(32), recipient=recipient, asset=asset,
                      amount=str(AMOUNT), nonce=nonce, valid_until=ledger + 120)
        raw = (TransactionBuilder(server.load_account(treasury), NETWORK, base_fee=1000)
               .append_invoke_contract_function_op(contract, "execute", [payment_value(intent)])
               .set_timeout(300).build())
        simulation = server.simulate_transaction(raw, auth_mode=AuthMode.RECORD)
        check(not simulation.error and not simulation.restore_preamble, "record simulation failed")
        prepared = server.prepare_transaction(raw, simulation)
        check(0 < prepared.transaction.fee <= MAX_FEE, "unexpected fee")
        operation = prepared.transaction.operations[0]
        source, review = split_authorizations(operation, reviewer)
        # Negative test is an enforce-mode simulation, never submitted.
        negative = copy.deepcopy(prepared)
        negative.transaction.operations[0].auth = [source]
        denied = server.simulate_transaction(negative, auth_mode=AuthMode.ENFORCE)
        check(auth_failure(denied), "missing reviewer did not produce explicit auth rejection: " + str(denied.error)[:500])
        check(int(invoke(contract, "next_nonce")) == nonce and balance() == before,
              "state changed after negative simulation")
        expiry = min(intent["valid_until"], simulation.latest_ledger + 60)
        signed_review = authorize_entry(review, approver, expiry, NETWORK)
        operation.auth = [source, signed_review]
        # Confirm that the actual signed authorization is accepted before submission.
        enforced = server.simulate_transaction(prepared, auth_mode=AuthMode.ENFORCE)
        check(not enforced.error and not enforced.restore_preamble, "signed authorization simulation failed: " + str(enforced.error)[:500])
        prepared.sign(treasurer)
        tx_hash = prepared.hash_hex()
        sent = server.send_transaction(prepared)
        check(sent.hash == tx_hash and sent.status == SendTransactionStatus.PENDING,
              "submission not confirmed pending: " + sent.status.value)
        for _ in range(45):
            tx = server.get_transaction(tx_hash)
            if tx.status != GetTransactionStatus.NOT_FOUND:
                break
            time.sleep(2)
        check(tx.status == GetTransactionStatus.SUCCESS and tx.transaction_hash == tx_hash,
              "dual transaction not confirmed: " + tx.status.value)
        check(tx.ledger is not None and tx.ledger <= intent["valid_until"], "invalid execution ledger")
        # Confirm the exact envelope was persisted, including the reviewer authorization.
        check(tx.envelope_xdr is not None and tx.envelope_xdr == prepared.to_xdr(),
              "confirmed envelope differs from submitted signed envelope")
        confirmed_ledger = tx.ledger
    receipt = invoke(contract, "get_receipt", "--reference", intent["reference"])
    for key in ("reference", "recipient", "asset"):
        check(receipt[key].removeprefix("0x") == intent[key], "receipt mismatch: " + key)
    check(int(receipt["amount"]) == AMOUNT and int(receipt["nonce"]) == nonce
          and receipt["reviewed"] is True and receipt["treasury"] == treasury
          and int(receipt["ledger"]) == confirmed_ledger
          and int(receipt["treasury_after"]) >= int(policy["min_reserve"]), "receipt mismatch")
    after = balance()
    next_nonce = int(invoke(contract, "next_nonce"))
    check(after - before == AMOUNT and next_nonce == nonce + 1, "settlement state mismatch")
    evidence = dict(schema="splitledger.testnet-dual-settlement.v1", network="testnet",
                    contract_id=contract, transaction_hash=tx_hash, transaction_status="SUCCESS",
                    ledger=confirmed_ledger, intent=intent, receipt=receipt,
                    reviewer=reviewer, treasury=treasury, authorization_expiry_ledger=expiry,
                    treasury_envelope_signed=True, reviewer_authorization_signed=True,
                    signed_envelope_readback_verified=True, missing_reviewer_enforce_rejected=True,
                    negative_state_unchanged=True, signed_enforce_simulation_passed=True,
                    recipient_balance_before=str(before), recipient_balance_after=str(after),
                    next_nonce=next_nonce, receipt_readback_verified=True)
    with output.open("x") as f:
        json.dump(evidence, f, indent=2)
        f.write("\n")
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    check(len(sys.argv) == 7, "expected contract asset treasury reviewer recipient output")
    try:
        run(*sys.argv[1:6], Path(sys.argv[6]))
    except Exception as exc:
        # Avoid traceback locals or SDK error bodies that could contain key material.
        if isinstance(exc, RuntimeError):
            print(str(exc), file=sys.stderr)
        else:
            print("Dual settlement failed: " + type(exc).__name__, file=sys.stderr)
        sys.exit(1)

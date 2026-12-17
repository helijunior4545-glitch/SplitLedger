"""Offline checks using the real pinned Stellar SDK; no RPC or private keys persisted."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace as NS
import unittest

from stellar_sdk import Account, Address, Keypair, Network, StrKey, TransactionBuilder, scval

spec = importlib.util.spec_from_file_location("dual", Path(__file__).with_name("testnet-dual.py"))
dual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dual)


class DualAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.treasury = Keypair.random().public_key
        self.reviewer = Keypair.random().public_key
        self.contract = StrKey.encode_contract(b"\x01" * 32)
        self.asset = StrKey.encode_contract(b"\x02" * 32)
        self.intent = dict(amount=str(dual.AMOUNT), asset=self.asset, nonce=1,
                           reference="01"*32, recipient=Keypair.random().public_key, valid_until=120)
        self.op = (TransactionBuilder(Account(self.treasury, 0), Network.TESTNET_NETWORK_PASSPHRASE, 1000)
                   .append_invoke_contract_function_op(self.contract, "execute", [dual.payment_value(self.intent)])
                   .set_timeout(300).build().transaction.operations[0])
        root = NS(function=NS(contract_fn=self.op.host_function.invoke_contract))
        self.source = NS(root_invocation=root, credentials=NS(type=dual.CREDENTIAL.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT))
        self.review = NS(root_invocation=root, credentials=NS(type=dual.CREDENTIAL.SOROBAN_CREDENTIALS_ADDRESS_V2,
                         address_v2=NS(address=Address(self.reviewer).to_xdr_sc_address())))
        self.op.auth = [self.source, self.review]

    def test_payment_encoding_exact_types(self):
        fields = {scval.from_symbol(k): v for k, v in scval.from_map(dual.payment_value(self.intent)).items()}
        self.assertEqual(scval.from_int128(fields["amount"]), 500_000_000)
        self.assertEqual(scval.from_uint64(fields["nonce"]), 1)
        self.assertEqual(scval.from_uint32(fields["valid_until"]), 120)
        self.assertEqual(scval.from_bytes(fields["reference"]), bytes.fromhex(self.intent["reference"]))

    def test_distinct_authorizations(self):
        self.assertEqual(dual.split_authorizations(self.op, self.reviewer), (self.source, self.review))

    def test_missing_reviewer(self):
        self.op.auth = [self.source]
        with self.assertRaisesRegex(RuntimeError, "expected one treasury"):
            dual.split_authorizations(self.op, self.reviewer)

    def test_duplicate_reviewer(self):
        self.op.auth.append(self.review)
        with self.assertRaisesRegex(RuntimeError, "expected one treasury"):
            dual.split_authorizations(self.op, self.reviewer)

    def test_wrong_reviewer(self):
        with self.assertRaisesRegex(RuntimeError, "unexpected authorization address"):
            dual.split_authorizations(self.op, self.treasury)

    def test_wrong_signed_invocation(self):
        self.review.root_invocation = NS(function=NS(contract_fn=None))
        with self.assertRaisesRegex(RuntimeError, "authorization root differs"):
            dual.split_authorizations(self.op, self.reviewer)

    def test_only_auth_failure_counts(self):
        self.assertTrue(dual.auth_failure(NS(error="HostError: Error(Auth, InvalidAction)")))
        for error in (None, "network timeout", "Error(Contract, #7)"):
            self.assertFalse(dual.auth_failure(NS(error=error)))


if __name__ == "__main__":
    unittest.main()

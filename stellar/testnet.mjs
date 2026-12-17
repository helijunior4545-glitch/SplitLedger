import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const hex = /^[a-f0-9]{64}$/;
const contract = /^C[A-Z2-7]{55}$/;
const account = /^G[A-Z2-7]{55}$/;
const decimal = /^(0|[1-9][0-9]*)$/;
const sha = data => createHash('sha256').update(data).digest('hex');
const check = (condition, message) => { if (!condition) throw new Error('Testnet evidence: ' + message); };
const int = value => { check(typeof value === 'string' && decimal.test(value), 'invalid units'); return BigInt(value); };

/** Checks archival integrity and cross-record consistency, never live chain state. */
export function verifyArchive(source, deploymentBytes, settlementBytes) {
  const d = JSON.parse(deploymentBytes), s = JSON.parse(settlementBytes);
  check(source.schema === 'splitledger.testnet-source.v1' &&
    source.repository === 'helijunior4545-glitch/SplitLedger' &&
    /^[a-f0-9]{40}$/.test(source.commit) && Number.isSafeInteger(source.run_id) && source.run_id > 0 &&
    Number.isSafeInteger(source.artifact_id) && source.artifact_id > 0 && hex.test(source.artifact_sha256), 'invalid source');
  check(sha(deploymentBytes) === source.deployment_sha256 && sha(settlementBytes) === source.settlement_sha256, 'archive digest mismatch');
  check(d.schema === 'splitledger.testnet-deployment.v1' && s.schema === 'splitledger.testnet-settlement.v1' &&
    d.network === 'testnet' && s.network === 'testnet', 'unexpected schema or network');
  check(contract.test(d.contract_id) && d.contract_id === s.contract_id && hex.test(d.wasm_sha256) &&
    hex.test(s.transaction_hash) && s.transaction_status === 'SUCCESS', 'invalid transaction identity');
  const {policy:p} = d, {intent:i,receipt:r} = s;
  check(d.policy_readback_verified === true && d.payment_executed === false && d.next_nonce === 0, 'deployment readback');
  check(contract.test(p.asset) && account.test(p.treasury) && account.test(p.reviewer) && p.treasury !== p.reviewer &&
    p.recipients.includes(i.recipient) && account.test(i.recipient) && i.asset === p.asset, 'policy identity');
  check(hex.test(i.reference) && i.reference !== '0'.repeat(64) && i.nonce === d.next_nonce &&
    Number.isSafeInteger(s.ledger) && s.ledger > 0 && Number.isSafeInteger(i.valid_until) && s.ledger <= i.valid_until, 'invalid intent');
  for (const key of ['reference','recipient','asset','amount','nonce']) check(r[key] === i[key], 'receipt mismatch: ' + key);
  const amount = int(i.amount), before = int(s.recipient_balance_before), after = int(s.recipient_balance_after);
  check(amount > 0n && amount <= int(p.max_amount) && after-before === amount, 'recipient balance mismatch');
  check(r.treasury === p.treasury && int(r.treasury_after) >= int(p.min_reserve) &&
    r.reviewed === (amount >= int(p.review_threshold)) && r.ledger === s.ledger, 'receipt policy mismatch');
  check(s.next_nonce === i.nonce+1 && s.receipt_readback_verified === true &&
    s.replay_simulation_rejected === true && s.duplicate_reference_simulation_rejected === true &&
    s.no_additional_payment === true, 'missing verification');
  return {schema:'splitledger.testnet-archive.v1',mode:'historical_testnet',liveVerified:false,
    archiveIntegrity:'consistent',source,deployment:d,settlement:s};
}

export async function loadArchive() {
  const read = name => readFile(new URL('./testnet/'+name,import.meta.url));
  const [source,d,s] = await Promise.all([read('source.json'),read('testnet-deployment.json'),read('testnet-settlement.json')]);
  return verifyArchive(JSON.parse(source),d,s);
}

// Two consecutive receipts from one deployment; first payment proof is verified
// independently before the reviewed payment is checked.
export function verifyDualArchive(source, deploymentBytes, settlementBytes, dualBytes) {
  const first = verifyArchive(source, deploymentBytes, settlementBytes);
  check(sha(dualBytes) === source.dual_settlement_sha256, 'dual archive digest mismatch');
  const s = JSON.parse(dualBytes), {deployment:d,settlement:initial} = first;
  const {policy:p} = d, {intent:i,receipt:r} = s;
  check(s.schema === 'splitledger.testnet-dual-settlement.v1' && s.network === 'testnet' &&
    s.contract_id === d.contract_id && hex.test(s.transaction_hash) &&
    s.transaction_hash !== initial.transaction_hash && s.transaction_status === 'SUCCESS', 'dual transaction identity');
  check(account.test(s.reviewer) && s.reviewer === p.reviewer &&
    s.treasury === p.treasury && s.reviewer !== s.treasury &&
    i.recipient === initial.intent.recipient && i.asset === p.asset, 'dual signer or policy identity');
  check(hex.test(i.reference) && i.reference !== '0'.repeat(64) && i.reference !== initial.intent.reference &&
    i.nonce === initial.next_nonce && s.next_nonce === i.nonce+1 &&
    Number.isSafeInteger(s.ledger) && s.ledger >= initial.ledger &&
    Number.isSafeInteger(i.valid_until) && s.ledger <= i.valid_until &&
    Number.isSafeInteger(s.authorization_expiry_ledger) && s.ledger <= s.authorization_expiry_ledger &&
    s.authorization_expiry_ledger <= i.valid_until, 'dual intent sequence or expiry');
  for (const key of ['reference','recipient','asset','amount','nonce']) check(r[key] === i[key], 'dual receipt mismatch: '+key);
  const amount = int(i.amount), before = int(s.recipient_balance_before), after = int(s.recipient_balance_after);
  check(amount === int(p.review_threshold) && amount > 0n && amount <= int(p.max_amount) &&
    before === int(initial.recipient_balance_after) && after-before === amount, 'dual balance or threshold mismatch');
  check(r.reviewed === true && r.treasury === p.treasury && r.ledger === s.ledger &&
    int(r.treasury_after) >= int(p.min_reserve), 'dual receipt policy mismatch');
  for (const flag of ['treasury_envelope_signed','reviewer_authorization_signed','signed_envelope_readback_verified',
    'missing_reviewer_enforce_rejected','negative_state_unchanged','signed_enforce_simulation_passed','receipt_readback_verified']) {
    check(s[flag] === true, 'dual missing verification: '+flag);
  }
  return {schema:'splitledger.testnet-dual-archive.v1',mode:'historical_testnet',liveVerified:false,
    archiveIntegrity:'consistent',source,deployment:d,initialSettlement:initial,settlement:s};
}
export async function loadDualArchive() {
  const read = name => readFile(new URL('./testnet/dual/'+name,import.meta.url));
  const [source,d,s,dual] = await Promise.all([read('source.json'),read('testnet-deployment.json'),
    read('testnet-settlement.json'),read('testnet-dual-settlement.json')]);
  return verifyDualArchive(JSON.parse(source),d,s,dual);
}

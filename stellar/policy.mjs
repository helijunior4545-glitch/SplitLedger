import { createHash } from 'node:crypto';

export const POLICY = Object.freeze({
  id: 'treasury-default', version: 1, network: 'stellar:testnet',
  asset: 'DEMO_USDC', maxAmount: '10000.0000000', minReserve: '2500.0000000',
  reviewThreshold: '5000.0000000', recipients: Object.freeze(['vendor-alpha','vendor-beta'])
});
const decimal = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export function units(value) {
  if(typeof value !== 'string' || !decimal.test(value)) throw new Error('Use a non-negative decimal with at most 7 decimal places.');
  const [whole, fraction=''] = value.split('.');
  return BigInt(whole)*10000000n+BigInt(fraction.padEnd(7,'0'));
}
export function amount(value) {
  const negative=value<0n; const v=negative?-value:value;
  return (negative?'-':'')+String(v/10000000n)+'.'+String(v%10000000n).padStart(7,'0');
}
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function id(value) {
  if(typeof value !== 'string'||!identifier.test(value)) throw new Error('Invalid reference or recipient.');
  return value;
}
export function evaluate(input, policy=POLICY) {
  if(!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid payment request.');
  const intent = {reference:id(input.reference), recipient:id(input.recipient), asset:id(input.asset),
    amount:amount(units(input.amount)), balance:amount(units(input.balance))};
  const n=units(intent.amount), b=units(intent.balance);
  const rules=[
    {id:'asset',label:'Approved asset',pass:intent.asset===policy.asset},
    {id:'recipient',label:'Approved beneficiary',pass:policy.recipients.includes(intent.recipient)},
    {id:'amount',label:'Positive amount within limit',pass:n>0n&&n<=units(policy.maxAmount)},
    {id:'reserve',label:'Minimum treasury reserve',pass:b-n>=units(policy.minReserve)},
    {id:'review',label:'Additional authorization required',pass:n<units(policy.reviewThreshold)}
  ];
  const blocked=rules.slice(0,4).some(r=>!r.pass);
  const decision=blocked?'blocked':rules[4].pass?'eligible':'review_required';
  const material={schema:'splitledger.policy-preview.v1',mode:policy===POLICY?'simulation':'testnet-planning',policy,intent,
    remainingBalance:amount(b-n),rules,decision};
  return {...material,evidenceDigest:digest(material)};
}
export function reconcile(input, observation) {
  const preview=evaluate(input);
  if(!observation || typeof observation!=='object'||Array.isArray(observation)) throw new Error('Invalid observation.');
  const observed={reference:id(observation.reference),recipient:id(observation.recipient),asset:id(observation.asset),amount:amount(units(observation.amount))};
  const mismatches=['reference','recipient','asset','amount'].filter(key=>preview.intent[key]!==observed[key]);
  const report={schema:'splitledger.reconciliation-preview.v1',mode:'simulation',policyDigest:preview.evidenceDigest,
    observed,mismatches,decision:preview.decision!=='eligible'?'not_authorized':mismatches.length?'mismatch':'matched'};
  return {...report,evidenceDigest:digest(report)};
}

const $=id=>document.getElementById(id);
const payment=$('payment'), reconciliation=$('reconcile');
let latest=null, lastEvidence=null, latestReport=null;
const counts={eligible:0,review_required:0,blocked:0};
const names={eligible:'Eligible',review_required:'Review required',blocked:'Blocked'};
const formData=form=>Object.fromEntries(new FormData(form));
const post=async(path,body)=>{
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const json=await response.json();if(!response.ok)throw new Error(json.error);return json;
};
function saveEvidence(record){lastEvidence=record;$('fingerprint').textContent=record.evidenceDigest;$('download').disabled=false;}
function updateCounters(){for(const [key,id] of [['eligible','eligible'],['review_required','review'],['blocked','blocked']])$(id).textContent=counts[key];$('total').textContent=Object.values(counts).reduce((a,b)=>a+b,0);}
function addEvent(record){const el=document.createElement('div'),ref=document.createElement('span'),status=document.createElement('strong');ref.textContent=record.intent.reference+' · '+record.intent.amount+' DEMO units';status.textContent=names[record.decision];status.className=record.decision==='eligible'?'pass':'fail';el.append(ref,status);const events=$('events');if(events.firstElementChild?.tagName==='P')events.replaceChildren();events.prepend(el);if(events.children.length>30)events.lastElementChild.remove();}
payment.addEventListener('submit',async e=>{
  e.preventDefault();const submit=payment.querySelector('[type=submit]');submit.disabled=true;
  latest=null;lastEvidence=null;latestReport=null;$('download').disabled=true;$('fingerprint').textContent='No evidence generated yet.';$('reconcile-button').disabled=true;$('reconcile-result').textContent='Evaluate a payment first.';
  $('outcome').textContent='Evaluating';$('outcome').className='tag';$('remaining').textContent='—';$('checks').replaceChildren();
  try{
    const result=await post('/api/evaluate',formData(payment));latest=result;counts[result.decision]++;updateCounters();
    $('outcome').textContent=names[result.decision];$('outcome').className='tag '+(result.decision==='eligible'?'pass':'fail');
    $('remaining').textContent=result.remainingBalance;
    const items=result.rules.map(rule=>{const li=document.createElement('li'),label=document.createElement('span'),status=document.createElement('strong');label.textContent=rule.label;status.textContent=rule.pass?'PASS':rule.id==='review'?'REVIEW':'FAIL';status.className=rule.pass?'pass':'fail';li.append(label,status);return li;});$('checks').replaceChildren(...items);
    $('message').textContent= result.decision==='eligible'?'Eligible for preview only. No transaction submitted.':result.decision==='blocked'?'Blocked by policy. No transaction submitted.':'Requires additional authorization; approvals are not implemented.';
    for(const key of ['reference','recipient','asset','amount'])reconciliation.elements[key].value=result.intent[key];
    $('reconcile-button').disabled=false;$('reconcile-result').textContent='Edit or compare the sample observation.';addEvent(result);saveEvidence(result);
  }catch(error){$('message').textContent=error.message;$('outcome').textContent='Invalid request';}finally{submit.disabled=false;}
});
$('blocked-example').addEventListener('click',()=>{payment.elements.recipient.value='unapproved-vendor';payment.elements.amount.value='12000';payment.requestSubmit();});
reconciliation.addEventListener('submit',async e=>{e.preventDefault();if(!latest)return;const target=latest;$('reconcile-button').disabled=true;try{const report=await post('/api/reconcile',{intent:target.intent,observation:formData(reconciliation)});if(latest!==target)return;latestReport=report;$('reconcile-result').textContent=report.decision==='matched'?'Sample matches evaluated intent. No chain proof.':report.decision==='not_authorized'?'Payment was not eligible under the policy.':'Mismatch: '+report.mismatches.join(', ');saveEvidence(report);}catch(error){$('reconcile-result').textContent=error.message;}finally{if(latest===target)$('reconcile-button').disabled=false;}});
$('download').addEventListener('click',()=>{if(!lastEvidence)return;const url=URL.createObjectURL(new Blob([JSON.stringify({schema:'splitledger.evidence-bundle.v1',preview:latest,reconciliation:latestReport},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='splitledger-evidence.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
document.querySelectorAll('.nav').forEach(link=>link.addEventListener('click',()=>{document.querySelectorAll('.nav').forEach(x=>x.classList.remove('active'));link.classList.add('active');}));

$('verify').addEventListener('submit',async e=>{
  e.preventDefault();const output=$('verify-result'),button=e.currentTarget.querySelector('button');
  button.disabled=true;output.className='notice';output.textContent='Checking bundle…';
  try{
    const file=$('evidence-file').files[0];
    if(!file||file.size>16384)throw new Error('Select a JSON bundle no larger than 16 KiB.');
    const report=await post('/api/evidence/verify',JSON.parse(await file.text()));
    output.className='notice '+(report.status==='consistent'?'pass':'fail');
    output.textContent=report.status==='consistent'
      ? 'Consistent · '+(report.scope==='preview_only'?'Policy preview':'Policy and reconciliation')+' · No chain verification.'
      : 'Inconsistent record: '+report.stage.replaceAll('_',' ')+'.';
  }catch(error){output.className='notice fail';output.textContent=error.message;}
  finally{button.disabled=false;}
});

import {connectWallet,signWalletMessage} from './wallet-adapter.mjs';
const $=id=>document.getElementById(id);
let access=null,snapshot=null,busy=false;
const states={pending_review:'Pending review',ready_for_signing:'Ready for signing · demo',signed_offchain:'Signed off-chain',blocked:'Policy blocked',rejected:'Rejected'};
const signs={pending_review:'review',ready_for_signing:'pass',signed_offchain:'pass',blocked:'fail',rejected:'fail'};
const fmt=value=>String(value).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
function node(tag,text,cls){
  const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;
}
function message(text,error=false){$('wf-message').textContent=text;$('wf-message').className='notice'+(error?' fail':'');}
function clearCodes(){
  $('wf-requester-code').value='';$('wf-reviewer-code').value='';$('wf-invite').hidden=true;
}
async function api(path,body,code=access){
  const headers={};if(code)headers.Authorization='Bearer '+code;
  if(body!==undefined)headers['Content-Type']='application/json';
  const response=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store'});
  const result=await response.json();
  if(!response.ok){const e=new Error(result.error||'Request failed.');e.status=response.status;throw e;}
  return result;
}
function reset(){
  access=null;snapshot=null;clearCodes();$('wf-entry').hidden=false;$('wf-active').hidden=true;
  $('wf-queue').replaceChildren();$('wf-join').reset();$('wf-request').reset();
  $('wf-role').textContent='';$('wf-expiry').textContent='';
}
function render(data){
  snapshot=data;
  const role=data.identity.role;
  $('wf-entry').hidden=true;$('wf-active').hidden=false;$('wf-request').hidden=role!=='requester';
  $('wf-role').textContent=role==='requester'?'Requester':'Reviewer';
  $('wf-expiry').textContent='Expires '+new Date(data.expiresAt).toLocaleTimeString();
  const wallet=data.wallets[role];
  $('wf-wallet-address').textContent=wallet?'Verified address: '+wallet.address:'No wallet bound to this role.';
  $('wf-wallet-connect').disabled=Boolean(wallet);
  $('wf-balance').textContent=fmt(data.availableBalance);
  $('wf-pending').textContent=data.requests.filter(r=>r.status==='pending_review').length;
  $('wf-ready').textContent=data.requests.filter(r=>['ready_for_signing','signed_offchain'].includes(r.status)).length;
  $('wf-blocked').textContent=data.requests.filter(r=>['blocked','rejected'].includes(r.status)).length;
  const queue=$('wf-queue');queue.replaceChildren();
  if(!data.requests.length){queue.append(node('p','No payment requests yet.','muted'));return;}
  for(const r of data.requests){
    const card=node('article',undefined,'wf-item'), top=node('div',undefined,'wf-item-head'), heading=node('div');
    heading.append(node('strong',r.preview.intent.reference),node('p',r.preview.intent.recipient+' · '+fmt(r.preview.intent.amount)+' '+r.preview.intent.asset,'muted'));
    top.append(heading,node('span',states[r.status]||r.status,'tag '+signs[r.status]));card.append(top);
    const summary=node('p',r.status==='blocked'?'Rule failures: '+r.preview.rules.slice(0,4).filter(rule=>!rule.pass).map(rule=>rule.label).join(', '):'Policy: '+r.preview.decision.replaceAll('_',' ')+' · projected balance '+fmt(r.preview.remainingBalance),'muted');
    card.append(summary);
    const details=node('details',undefined,'proof-details');details.append(node('summary','Decision history'));
    const events=node('ol',undefined,'wf-events');
    for(const event of r.events){
      const li=node('li');li.append(node('strong',event.action+' · '+event.actorRole),node('p',new Date(event.timestamp).toLocaleString()+' · '+states[event.status],'muted'),node('code',event.digest));
      if(event.note)li.append(node('p',event.note));events.append(li);
    }
    details.append(events);card.append(details);
    if(role==='reviewer'&&r.status==='pending_review'){
      const actions=node('div',undefined,'actions'), note=node('input');
      note.placeholder='Optional decision note';note.maxLength=160;note.setAttribute('aria-label','Decision note for '+r.preview.intent.reference);
      card.append(note);
      for(const [decision,label,cls] of [['approve','Approve request','primary'],['reject','Reject request','secondary']]){
        const button=node('button',label,cls);button.type='button';
        button.addEventListener('click',()=>perform(async()=>{
          render(await api('/api/workflow/requests/'+r.id+'/review',{decision,expectedVersion:r.version,note:note.value}));
          message(decision==='approve'?'Approved for demo signing. No transaction submitted.':'Request rejected; demo reserve released.');
        }));
        actions.append(button);
      }card.append(actions);
    }
    if(['ready_for_signing','signed_offchain'].includes(r.status)){
      card.append(node('p','Wallet signatures: '+Object.keys(r.walletSignatures).length+'/'+r.requiredSigners.length+' · '+r.requiredSigners.map(signer=>signer+(r.walletSignatures[signer]?' ✓':' pending')).join(' · '),'muted'));
      if(r.status==='signed_offchain')card.append(node('p','Intent signed off-chain. No transaction submitted.','muted'));
      if(r.status==='ready_for_signing'&&r.requiredSigners.includes(role)&&!r.walletSignatures[role]){
        const button=node('button','Sign off-chain intent','primary');button.type='button';button.disabled=!wallet;
        button.addEventListener('click',()=>perform(async()=>{
          const path='/api/workflow/requests/'+r.id;
          const c=await api(path+'/sign-challenge',{expectedVersion:r.version});
          const signature=await signWalletMessage(window.freighterApi,wallet.address,c.message);
          render(await api(path+'/sign',{expectedVersion:r.version,challengeId:c.challengeId,signature}));
          message('Wallet signature verified. No funds moved.');
        }));card.append(button);
      }
    }
    queue.append(card);
  }
}
async function perform(run){
  if(busy)return;busy=true;$('workflow').setAttribute('aria-busy','true');
  try{await run();}
  catch(error){
    if(error.status===401&&access)reset();
    message(error.message+(error.status===409?' Refresh the queue if needed.':''),true);
  }finally{busy=false;$('workflow').removeAttribute('aria-busy');}
}
$('wf-create').addEventListener('click',()=>perform(async()=>{
  const result=await api('/api/workflow/workspaces',{},null);
  access=result.requesterCode;render(result.workspace);
  $('wf-requester-code').value=result.requesterCode;$('wf-reviewer-code').value=result.reviewerCode;$('wf-invite').hidden=false;
  message('Workspace created. Save both codes before closing this page.');
}));
$('wf-join').addEventListener('submit',event=>{
  event.preventDefault();const code=new FormData(event.currentTarget).get('code');
  perform(async()=>{
    const data=await api('/api/workflow',undefined,code);
    access=code;clearCodes();$('wf-join').reset();render(data);message('Workspace joined as '+data.identity.role+'.');
  });
});
$('wf-wallet-connect').addEventListener('click',()=>perform(async()=>{
  const address=await connectWallet(window.freighterApi);
  const c=await api('/api/workflow/wallet/challenge',{address});
  const signature=await signWalletMessage(window.freighterApi,address,c.message);
  render(await api('/api/workflow/wallet/verify',{challengeId:c.challengeId,signature}));
  message('Wallet ownership proof verified for this role.');
}));
$('wf-hide-codes').addEventListener('click',clearCodes);
$('wf-leave').addEventListener('click',()=>{if(!busy){reset();message('Workspace left. Use its saved access code to rejoin before expiry.');}});
$('wf-refresh').addEventListener('click',()=>perform(async()=>{render(await api('/api/workflow'));message('Queue refreshed.');}));
$('wf-request').addEventListener('submit',event=>{
  event.preventDefault();const body=Object.fromEntries(new FormData(event.currentTarget));body.asset='DEMO_USDC';
  perform(async()=>{
    render(await api('/api/workflow/requests',body));$('wf-request').elements.reference.value='';
    message('Request recorded. Review the queue for its policy outcome.');
  });
});
$('wf-export').addEventListener('click',()=>{
  if(!snapshot||busy)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}));
  const a=node('a');a.href=url;a.download='splitledger-demo-workspace.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});

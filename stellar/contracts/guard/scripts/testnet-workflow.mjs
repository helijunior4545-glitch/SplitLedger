// CI only: disposable Testnet identities created by the existing deployment script.
// Never prints or stores a secret, signed envelope, or bearer code.
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {Keypair,Transaction,Networks} from '@stellar/stellar-sdk';
import {createHash} from 'node:crypto';
import {createChain} from '../../../chain.mjs';
import {createWorkflow} from '../../../workflow.mjs';
import {createPersistentWorkflow,workflowPool} from '../../../persistence.mjs';
const [deployment,output]=process.argv.slice(2);
if(process.env.STELLAR_DISPOSABLE_TESTNET!=='1'||!deployment||!output)throw Error('Disposable Testnet only.');
const config=JSON.parse(await readFile(deployment,'utf8')),chain=createChain(config);
const key=name=>Keypair.fromSecret(execFileSync('stellar',['keys','secret',name],{encoding:'utf8',timeout:15000}).trim());
const treasury=key('treasury'),reviewer=key('reviewer');
if(treasury.publicKey()!==chain.policy.treasury||reviewer.publicKey()!==chain.policy.reviewer)throw Error('Identity mismatch.');
const databaseUrl=process.env.SPLITLEDGER_TEST_POSTGRES_URL;
let pool=databaseUrl?workflowPool(databaseUrl):null;
let engine=pool?await createPersistentWorkflow({pool,chain}):createWorkflow({chain});
try{
const {requesterCode:a,reviewerCode:b}=await engine.create({mode:'testnet'});
const messageSign=(k,m)=>Buffer.from(k.sign(createHash('sha256').update('Stellar Signed Message:\n').update(m).digest())).toString('base64');
for(const [code,k] of [[a,treasury],[b,reviewer]]){
 const c=await engine.walletChallenge(code,{address:k.publicKey()});await engine.walletVerify(code,{challengeId:c.challengeId,signature:messageSign(k,c.message)});
}
let r=(await engine.submit(a,{reference:'CI-WORKFLOW-1',recipient:chain.policy.recipients[0],amount:chain.policy.reviewThreshold,asset:'XLM'})).requests[0];
r=(await engine.review(b,r.id,{decision:'approve',expectedVersion:r.version})).requests[0];
for(const [code,k] of [[a,treasury],[b,reviewer]]){
 const c=await engine.signChallenge(code,r.id,{expectedVersion:r.version});r=(await engine.signRequest(code,r.id,{expectedVersion:r.version,challengeId:c.challengeId,signature:messageSign(k,c.message)})).requests[0];
}
r=(await engine.chainAction(a,r.id,'prepare',{expectedVersion:r.version})).requests[0];
const preimage=Buffer.from(r.chain.reviewerPreimage,'base64');
const signature=Buffer.from(reviewer.sign(createHash('sha256').update(preimage).digest())).toString('base64');
r=(await engine.chainAction(b,r.id,'approve',{expectedVersion:r.version,signature})).requests[0];
const tx=new Transaction(r.chain.unsignedXdr,Networks.TESTNET);tx.sign(treasury);
r=(await engine.chainAction(a,r.id,'submit',{expectedVersion:r.version,signedXdr:tx.toXDR()})).requests[0];
let reopened=false;
if(pool){
 const txHash=r.chain.transactionHash;
 await pool.end();pool=workflowPool(databaseUrl);engine=await createPersistentWorkflow({pool,chain});
 r=(await engine.view(a)).requests.find(item=>item.id===r.id);
 if(!r||r.chain.transactionHash!==txHash)throw Error('Durable submission was not recovered.');
 reopened=true;
}
for(let i=0;i<45&&r.status!=='settled_testnet'&&r.chain.state!=='failed';i++){
 await new Promise(resolve=>setTimeout(resolve,2000));
 r=(await engine.chainAction(a,r.id,'reconcile',{expectedVersion:r.version})).requests[0];
}
if(r.status!=='settled_testnet')throw Error('Testnet workflow not confirmed: '+r.chain.state);
const evidence={schema:'splitledger.testnet-workflow.v1',network:'testnet',contract:chain.policy.contractId,wasmHash:chain.policy.wasmHash,transactionHash:r.chain.transactionHash,receipt:r.chain.receipt,requestId:r.id,policyDigest:r.preview.evidenceDigest,events:r.events,proofsVerified:2,storage:pool?'postgresql':'memory',reopenedAfterSubmission:reopened,confirmed:true};
await writeFile(output,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(evidence,null,2));
}finally{if(pool)await pool.end();}

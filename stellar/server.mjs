import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { evaluate,reconcile,POLICY } from './policy.mjs';
import { verifyBundle } from './evidence.mjs';
import { loadArchive, loadDualArchive } from './testnet.mjs';
import { createWorkflow, WorkflowError } from './workflow.mjs';
import {createChain} from './chain.mjs';
import {createPersistentWorkflow,workflowPool} from './persistence.mjs';
const databaseUrl=process.env.SPLITLEDGER_WORKFLOW_DATABASE_URL;
const chain=process.env.SPLITLEDGER_TESTNET_GUARD ? createChain(process.env.SPLITLEDGER_TESTNET_GUARD) : null;
if(chain&&!databaseUrl)throw Error('Testnet execution requires dedicated PostgreSQL workflow storage.');
const workflow=databaseUrl?await createPersistentWorkflow({pool:workflowPool(databaseUrl),chain}):createWorkflow();
const testnetArchive = await loadArchive().catch(error => { console.error(error.message); return null; });
const dualArchive = await loadDualArchive().catch(error => { console.error(error.message); return null; });
const files={'/':['index.html','text/html'], '/style.css':['style.css','text/css'], '/app.js':['app.js','text/javascript'], '/workflow.js':['workflow.js','text/javascript'], '/wallet-adapter.mjs':['wallet-adapter.mjs','text/javascript'], '/vendor/varial-7.0.0.js':['vendor/varial-7.0.0.js','text/javascript']};
const assets=new Map(await Promise.all(Object.entries(files).map(async ([url,[name,type]])=>[url,{type,body:await readFile(new URL('./web/'+name,import.meta.url))}])));
function json(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(body));}
async function readJson(req){
  if(req.headers['content-type']?.split(';')[0]!=='application/json') throw new Error('Use application/json.');
  let size=0;const chunks=[];
  for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>16384){req.resume();throw new Error('Request too large.');}chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function createHttpServer(workflow){return createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  const path=req.url.split('?')[0];
  const access=req.headers.authorization?.match(/^Bearer (slw_[a-f0-9]{64})$/)?.[1];
  try {
    if(req.method==='GET'){
      if(path==='/health/live')return json(res,200,{status:'ok'});
      if(path==='/health/ready'){const ready=workflow.ready?await workflow.ready():true;return json(res,ready?200:503,{status:ready?'ok':'unavailable',...workflow.capabilitiesInfo(),chainConnected:false});}
      if(path==='/api/testnet/evidence')return testnetArchive ? json(res,200,testnetArchive) : json(res,503,{error:'Historical evidence unavailable'});
      if(path==='/api/testnet/dual-evidence')return dualArchive ? json(res,200,dualArchive) : json(res,503,{error:'Historical dual evidence unavailable'});
      if(path==='/api/workflow/capabilities')return json(res,200,workflow.capabilitiesInfo());
      if(path==='/api/workflow')return json(res,200,await workflow.view(access));
      if(path==='/api/policy')return json(res,200,POLICY);
      const asset=assets.get(path);if(asset)return res.writeHead(200,{'Content-Type':asset.type+'; charset=utf-8'}).end(asset.body);
    }
    if(req.method==='POST'){
      if(path==='/api/workflow/workspaces')return json(res,201,await workflow.create(await readJson(req)));
      if(path==='/api/workflow/requests')return json(res,201,await workflow.submit(access,await readJson(req)));
      if(path==='/api/workflow/wallet/challenge')return json(res,200,await workflow.walletChallenge(access,await readJson(req)));
      if(path==='/api/workflow/wallet/verify')return json(res,200,await workflow.walletVerify(access,await readJson(req)));
      const execution=path.match(/^\/api\/workflow\/requests\/([0-9a-f-]{36})\/testnet\/(prepare|approve|submit|reconcile)$/);
      if(execution)return json(res,200,await workflow.chainAction(access,execution[1],execution[2],await readJson(req)));
      const match=path.match(/^\/api\/workflow\/requests\/([0-9a-f-]{36})\/(review|sign-challenge|sign)$/);
      if(match)return json(res,200,await workflow[({review:'review','sign-challenge':'signChallenge',sign:'signRequest'})[match[2]]](access,match[1],await readJson(req)));
    }
    if(req.method==='POST'&&['/api/evaluate','/api/reconcile','/api/evidence/verify'].includes(path)){
      const body=await readJson(req);
      return json(res,200,path==='/api/evaluate'?evaluate(body):path==='/api/reconcile'?reconcile(body.intent,body.observation):verifyBundle(body));
    }
    return json(res,404,{error:'Not found'});
  }catch(error){return json(res,error instanceof WorkflowError?error.status:400,{error:error.message||'Invalid request'});}
});}
export const server=createHttpServer(workflow);
if(process.argv[1]&&new URL('file://'+process.argv[1]).href===import.meta.url)server.listen(Number(process.env.PORT||8000),'0.0.0.0');

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createIdentityHandler } from "./identity-http.js";
import { createDeveloperHandler } from "./developer-api.js";
import { ReceiptError } from "./receipt.js";

// Exercise the real handlers over HTTP with the disposable PostgreSQL pool.
// Secure cookies are transported explicitly here: TLS is not simulated.
export async function verifyAuthenticatedHttp(pool,{org,foreignHeader,viewerHeader,invoiceId,fixture}){
 const origin="https://splitledger.example";
 const ledgerStatus=async()=>"ready";
 const readJson=async req=>{
  if(req.headers["content-type"]!=="application/json")throw new ReceiptError(415,"Expected JSON.");
  const parts=[];let bytes=0;
  for await(const part of req){bytes+=part.length;if(bytes>65536)throw new ReceiptError(413,"Too large.");parts.push(part);}
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
 };
 const identity=createIdentityHandler({pool,origin,ledgerStatus,readJson});
 const developer=createDeveloperHandler({pool,ledgerStatus,readJson,enabled:true});
 const server=createServer(async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const path=new URL(req.url,"http://localhost").pathname;
  if(await developer(req,res,path)||await identity(req,res,path))return;
  res.writeHead(404).end();
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const base="http://127.0.0.1:"+server.address().port;
 const get=async(path,status,headers={})=>{
  const response=await fetch(base+path,{headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  assert.equal(response.status,status,path);
  assert.equal(response.headers.get("cache-control"),"no-store");
  return response;
 };
 const post=async(path,status,body,headers={})=>{
  const response=await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,...headers},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(10000)});
  assert.equal(response.status,status,path);return response;
 };
 try{
  await get("/api/v1/operations",401);
  await get("/api/session",401);
  await post("/api/session/login",401,{accessKey:org.accessKey},{Origin:"https://foreign.example"});
  const login=await post("/api/session/login",200,{accessKey:org.accessKey});
  const set=login.headers.get("set-cookie");
  assert.ok(set?.startsWith("__Host-sl_session="));
  for(const flag of ["Secure","HttpOnly","SameSite=Strict","Path=/"])assert.ok(set.includes(flag));
  const cookie=set.split(";")[0],headers={Cookie:cookie};
  assert.equal((await (await get("/api/session",200,headers)).json()).tenantId,org.tenantId);
  const bearer={Authorization:"Bearer "+org.accessKey};
  const browser=await (await get("/api/organization/operations",200,headers)).json();
  const developerResult=await (await get("/api/v1/operations",200,bearer)).json();
  assert.deepEqual(browser.summary,developerResult.summary);
  await get("/api/v1/operations",401,headers);
  const audit=await (await get("/api/v1/audit?id="+invoiceId,200,bearer)).json();
  assert.equal(audit.invoice.state,"verified");
  assert.equal(audit.deliveries[0].state,"delivered");
  await get("/api/v1/audit?id="+invoiceId,404,{Authorization:foreignHeader});
  assert.equal(audit.invoice.customerReference,"customer-42");
  assert.equal(audit.invoice.orderReference,"order-101");
  assert.equal(audit.posting,null);
  assert.equal(browser.rows[0].posting_status,"awaiting_posting");
  const confirmation=audit.events.find(event=>event.kind==="confirmation_reached");
  const posting={invoiceId,sequence:confirmation.sequence,evidenceDigest:confirmation.evidence.evidenceDigest,externalReference:"ERP-412"};
  await post("/api/v1/postings",401,posting,headers);
  await post("/api/v1/postings",401,posting,{Authorization:viewerHeader});
  await post("/api/v1/postings",404,posting,{Authorization:foreignHeader});
  await post("/api/v1/postings",409,{...posting,evidenceDigest:"0".repeat(64)},bearer);
  const replies=await Promise.all([post("/api/v1/postings",200,posting,bearer),post("/api/v1/postings",200,posting,bearer)]);
  const [first,second]=await Promise.all(replies.map(response=>response.json()));
  assert.deepEqual(second,first);
  assert.equal(first.externalReference,"ERP-412");
  await post("/api/v1/postings",409,{...posting,externalReference:"ERP-duplicate"},bearer);
  const after=await (await get("/api/v1/audit?id="+invoiceId,200,bearer)).json();
  assert.equal(after.posting.externalReference,"ERP-412");
  assert.equal(after.posting.needsReview,false);
  await post("/api/organization/draft",401,{}, {...headers,Origin:"https://foreign.example"});
  const challenge=await (await post("/api/wallets/challenge",200,{addressHex:fixture.addressHex},headers)).json();
  const proof={challengeId:challenge.challengeId,...fixture.proof(challenge.payloadHex)};
  assert.equal((await (await post("/api/wallets/confirm",200,proof,headers)).json()).status,"already_verified");
  await post("/api/wallets/confirm",409,proof,headers);
  const signup={organization:"Self-service test",email:"first@example.test",password:"test-only-password"};
  await post("/api/session/register",401,signup,{Origin:"https://foreign.example"});
  await post("/api/session/register",400,{...signup,password:"short"});
  const entries=await Promise.all([201,400].map(async()=>fetch(base+"/api/session/register",{
    method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(signup),signal:AbortSignal.timeout(10000)
  })));
  assert.deepEqual(entries.map(entry=>entry.status).sort(),[201,400]);
  const registered=entries.find(entry=>entry.status===201);
  const registrationCookie=registered.headers.get("set-cookie").split(";")[0];
  const signupHeaders={Cookie:registrationCookie};
  const identity=await (await get("/api/session",200,signupHeaders)).json();
  assert.equal(identity.organization,signup.organization);
  assert.equal(identity.role,"owner");
  assert.notEqual(identity.tenantId,org.tenantId);
  assert.deepEqual(await (await get("/api/organization/payments",200,signupHeaders)).json(),[]);
  await get("/api/organization/audit?id="+invoiceId,404,signupHeaders);
  await post("/api/session/logout",200,{},signupHeaders);
  await get("/api/session",401,signupHeaders);
  await post("/api/session/login",401,{...signup,password:"incorrect-password"});
  const passwordLogin=await post("/api/session/login",200,{email:" FIRST@EXAMPLE.TEST ",password:signup.password});
  const passwordHeaders={Cookie:passwordLogin.headers.get("set-cookie").split(";")[0]};
  assert.equal((await (await get("/api/session",200,passwordHeaders)).json()).tenantId,identity.tenantId);
  await post("/api/session/logout",200,{},headers);
  await get("/api/session",401,headers);
 }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
}

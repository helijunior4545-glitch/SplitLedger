import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { publicIPv4,webhookConfig,signWebhook,startWebhookRuntime,sendWebhook } from "./webhook-delivery.js";
import { createDeveloperHandler } from "./developer-api.js";
const target={tenantId:"11111111-1111-4111-8111-111111111111",url:"https://receiver.example/events",secret:"ab".repeat(32)};
const env=row=>({SPLITLEDGER_WEBHOOK_ENABLED:"1",SPLITLEDGER_WEBHOOK_TARGETS:JSON.stringify([row])});
test("webhooks require explicit configuration and restrict destinations",()=>{
 assert.deepEqual(webhookConfig({}),[]);
 assert.deepEqual(webhookConfig(env(target)),[target]);
 for(const url of ["http://receiver.example","https://127.0.0.1","https://[::1]","https://receiver.example:8443","https://x:y@receiver.example","https://receiver.example/?secret=foo"])assert.throws(()=>webhookConfig(env({...target,url})));
 for(const ip of ["127.0.0.1","169.254.169.254","10.1.2.3","172.16.1.2","192.168.1.2","100.64.0.1","198.18.0.1","::ffff:127.0.0.1","224.1.1.1"])assert.equal(publicIPv4(ip),false);
 assert.equal(publicIPv4("8.8.8.8"),true);
});
test("signature binds raw payload and timestamp",()=>{
 const body='{"id":"event"}',timestamp="123";
 assert.equal(signWebhook(target.secret,timestamp,body),"v1="+createHmac("sha256",Buffer.from(target.secret,"hex")).update("123."+body).digest("hex"));
 assert.notEqual(signWebhook(target.secret,timestamp,body),signWebhook(target.secret,"124",body));
});
test("disabled API and webhook runtime fail closed",async()=>{
 const runtime=startWebhookRuntime(null,{env:env(target)});assert.equal(runtime.status(),"misconfigured");await runtime.stop();
 const handler=createDeveloperHandler({pool:null,enabled:false,ledgerStatus:async()=>assert.fail("unexpected probe")});
 let status;const res={setHeader(){},writeHead(code){status=code;return this;},end(){}};
 await handler({method:"GET"},res,"/api/v1/operations");assert.equal(status,503);
 await handler({method:"POST"},res,"/api/v1/operations");assert.equal(status,405);
});

test("delivery pins DNS, enforces TLS and rejects redirects",async()=>{
 const payload={id:"stable-event"};
 let calls=0;
 const deps={
  resolveHost:async(host,options)=>{assert.equal(host,"receiver.example");assert.deepEqual(options,{family:4,all:true});return [{address:"8.8.8.8",family:4}];},
  httpsRequest:(url,options,callback)=>{
   calls++;assert.equal(url.hostname,"receiver.example");assert.equal(options.rejectUnauthorized,true);assert.equal(options.servername,"receiver.example");
   options.lookup("receiver.example",{all:true},(error,addresses)=>{assert.equal(error,null);assert.deepEqual(addresses,[{address:"8.8.8.8",family:4}]);});
   const req=new EventEmitter();req.end=body=>{assert.equal(options.headers["X-SplitLedger-Signature"],signWebhook(target.secret,options.headers["X-SplitLedger-Timestamp"],body));callback({statusCode:302,destroy(){}});};return req;
  }
 };
 assert.equal(await sendWebhook(target,payload,undefined,deps),false);assert.equal(calls,1);
 await assert.rejects(sendWebhook(target,payload,undefined,{...deps,resolveHost:async()=>[{address:"8.8.8.8"},{address:"127.0.0.1"}]}),/Destination unavailable/);
 const abort=new AbortController();abort.abort();
 await assert.rejects(sendWebhook(target,payload,abort.signal,{...deps,resolveHost:async()=>assert.fail("DNS must not run")}),/Aborted/);
 assert.equal(calls,1);
});

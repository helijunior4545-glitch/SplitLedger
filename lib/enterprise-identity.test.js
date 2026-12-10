import test from "node:test";
import assert from "node:assert/strict";
import { publicOrigin,requireOrigin,sessionCookie,readSessionCookie } from "./enterprise-identity.js";
import { createLedgerCredential } from "./ledger-auth.js";
import { createIdentityHandler } from "./identity-http.js";
const origin="https://splitledger.example";
const token="sls_"+createLedgerCredential("11111111-1111-4111-8111-111111111111").token.slice(4);
test("only exact HTTPS origin accepted",()=>{
 assert.equal(publicOrigin(origin),origin);assert.equal(publicOrigin(""),null);
 for(const invalid of [origin+"/","http://splitledger.example",origin+"/path","https://a:b@splitledger.example"])assert.throws(()=>publicOrigin(invalid));
 assert.throws(()=>requireOrigin(origin,"https://attacker.example"));
 assert.throws(()=>requireOrigin(origin,undefined));
});
test("host-only session cookie is secure and unambiguous",()=>{
 const value=sessionCookie(token);
 assert.match(value,/^__Host-sl_session=sls_/);
 for(const flag of ["Path=/","HttpOnly","Secure","SameSite=Strict","Max-Age=28800"])assert.ok(value.includes(flag));
 assert.equal(readSessionCookie("other=1; "+value.split(";")[0]),token);
 assert.throws(()=>readSessionCookie(value.split(";")[0]+"; "+value.split(";")[0]));
 assert.throws(()=>readSessionCookie("__Host-sl_session=slp_invalid"));
 assert.match(sessionCookie(null),/Max-Age=0/);
});
test("identity endpoints fail closed when runtime is disabled",async()=>{
 let status;
 const handler=createIdentityHandler({pool:null,origin:null,ledgerStatus:async()=>assert.fail("unexpected probe"),readJson:async()=>assert.fail("unexpected read")});
 const response={setHeader(){},writeHead(code){status=code;return this;},end(){}};
 assert.equal(await handler({method:"GET",headers:{}},response,"/api/session"),true);assert.equal(status,503);
 assert.equal(await handler({method:"GET",headers:{}},response,"/api/session/login"),true);assert.equal(status,405);
 assert.equal(await handler({},response,"/other"),false);
});

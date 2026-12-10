import test from "node:test";
import assert from "node:assert/strict";
import { credentialCommand } from "./credential-admin.js";
const tenant="11111111-1111-4111-8111-111111111111",env={SPLITLEDGER_CREDENTIAL_TENANT:tenant,SPLITLEDGER_CONFIRM_TENANT:tenant};
test("credential commands require exact tenant confirmation and known action",()=>{
 assert.equal(credentialCommand(env,["list"]).tenantId,tenant);
 assert.equal(credentialCommand({...env,SPLITLEDGER_CREDENTIAL_SUBJECT:"operator"},["issue"]).subject,"operator");
 for(const args of [[],["delete"],["issue"],["revoke"],["list","extra"]])assert.throws(()=>credentialCommand(env,args));
 assert.throws(()=>credentialCommand({...env,SPLITLEDGER_CONFIRM_TENANT:"wrong"},["list"]));
});

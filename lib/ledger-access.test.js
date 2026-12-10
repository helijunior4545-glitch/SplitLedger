import test from "node:test";
import assert from "node:assert/strict";
import { createLedgerCredential, parseLedgerAuthorization, withLedgerAccess } from "./ledger-auth.js";
import { validateDraft, createLedgerDraft, listLedgerInvoices } from "./ledger-store.js";
import { recordPaymentEvent } from "./payment-repository.js";

const tenant = "11111111-1111-4111-8111-111111111111";
const credential = createLedgerCredential(tenant);
const header = "Bearer " + credential.token;
function poolFor(row, queryOverride=()=>undefined) {
  const calls = [], releases = [];
  const pool = { connect: async () => ({
    query: async (sql,args=[]) => {
      calls.push({sql,args});
      const result = queryOverride(sql,args);
      if (result !== undefined) return result;
      return {rows:sql.startsWith("SELECT c.subject") && row ? [row] : []};
    },
    release: broken => releases.push(broken),
  }) };
  return {pool,calls,releases};
}
const row = {subject:"operator-1",secret_digest:credential.secretDigest,role:"operator"};
test("credential contains random secret and canonical tenant routing", () => {
  const parsed = parseLedgerAuthorization(header);
  assert.equal(parsed.tenantId,tenant);
  assert.equal(parsed.id,credential.id);
  assert.deepEqual(parsed.digest,credential.secretDigest);
  assert.notEqual(createLedgerCredential(tenant).token,credential.token);
  assert.throws(()=>parseLedgerAuthorization(header+"\n"));
  assert.throws(()=>parseLedgerAuthorization("Bearer invalid"));
});
test("verified credential sets transaction-local tenant and releases on success",async()=>{
  const x=poolFor(row);
  assert.equal(await withLedgerAccess(x.pool,header,["operator"],async (_,actor)=>actor.tenantId),tenant);
  assert.deepEqual(x.calls[1].args,[tenant]);
  assert.equal(x.calls.at(-1).sql,"COMMIT");
  assert.deepEqual(x.releases,[false]);
});
test("bad digest, missing credential and insufficient role never call operation",async()=>{
  for(const candidate of [null,{...row,secret_digest:Buffer.alloc(32)},{...row,role:"viewer"}]){
    const x=poolFor(candidate);
    await assert.rejects(withLedgerAccess(x.pool,header,["operator"],async()=>assert.fail("unauthorized")));
    assert.equal(x.calls.at(-1).sql,"ROLLBACK");
    assert.deepEqual(x.releases,[false]);
  }
});
test("rollback failure discards pooled connection",async()=>{
  const x=poolFor(null,sql=>{if(sql==="ROLLBACK") throw Error("broken");});
  await assert.rejects(withLedgerAccess(x.pool,header,["operator"],async()=>null));
  assert.deepEqual(x.releases,[true]);
});
test("draft amounts remain exact and canonical",()=>{
  assert.deepEqual(validateDraft({reference:" Invoice ",agencyLovelace:"1000001",collaboratorLovelace:"2"}),{reference:"Invoice",agencyLovelace:"1000001",collaboratorLovelace:"2"});
  for(const bad of [0,"0","01","1.2","1e6","-1","1\n","45000000000000000"]) assert.throws(()=>validateDraft({reference:"X",agencyLovelace:bad,collaboratorLovelace:"1"}));
});
test("draft creation ignores caller-supplied tenant and payment status",async()=>{
  const x=poolFor(row,(sql,args)=>sql.startsWith("INSERT")?{rows:[{id:args[1],state:"draft"}]}:undefined);
  const result=await createLedgerDraft(x.pool,header,{reference:"X",agencyLovelace:"1",collaboratorLovelace:"2",tenantId:"other",state:"verified"});
  assert.equal(result.state,"draft");
  assert.equal(x.calls.find(c=>c.sql.startsWith("INSERT")).args[0],tenant);
});
test("viewer may read but cannot create invoices",async()=>{
  const x=poolFor({...row,role:"viewer"});
  assert.deepEqual(await listLedgerInvoices(x.pool,header),[]);
  await assert.rejects(createLedgerDraft(x.pool,header,{reference:"X",agencyLovelace:"1",collaboratorLovelace:"2"}));
});
test("event transaction releases connection on successful replay",async()=>{
  const x=poolFor(null,sql=>{
    if(sql.includes("FROM sl_memberships"))return {rows:[{role:"operator"}]};
    if(sql.includes("FROM sl_invoices"))return {rows:[{state:"issued",version:"2"}]};
    if(sql.includes("FROM sl_payment_events"))return {rows:[{kind:"issuance_observed",same:true,sequence:"2"}]};
  });
  assert.deepEqual(await recordPaymentEvent(x.pool,{tenantId:tenant,subject:"operator-1"},{invoiceId:"id",idempotencyKey:"k",kind:"issuance_observed",evidence:{}},8),{state:"issued",version:"2",replayed:true});
  assert.deepEqual(x.releases,[false]);
});
test("event transaction releases connection on authorization failure",async()=>{
  const x=poolFor(null);
  await assert.rejects(recordPaymentEvent(x.pool,{tenantId:tenant,subject:"operator-1"},{invoiceId:"id",idempotencyKey:"k",kind:"issuance_observed",evidence:{}},8));
  assert.deepEqual(x.releases,[false]);
});

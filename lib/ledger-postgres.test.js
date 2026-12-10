import test from "node:test";
import assert from "node:assert/strict";
import { applyLedgerMigrations } from "./ledger-migrations.js";
import { checkLedgerRuntime } from "./database-runtime.js";
import { provisionOrganization,openBrowserSession,browserIdentity,closeBrowserSession,withBrowserSession } from "./enterprise-identity.js";
import { createWalletChallenge,confirmWalletChallenge,listVerifiedWallets,revokeVerifiedWallet } from "./wallet-ownership.js";
import { createOrganizationDraft,attachOrganizationInvoice,refreshOrganizationPayment,listOrganizationPayments,toPaymentAddress } from "./organization-payments.js";
import { signingFixture } from "./wallet-ownership.test.js";
import { createLedgerCredential } from "./ledger-auth.js";
import { createLedgerDraft,listLedgerInvoices } from "./ledger-store.js";
import { withMonitorLease } from "./monitor-runtime.js";
import { monitorTenant } from "./settlement-monitor.js";
import { recordPaymentEvent } from "./payment-repository.js";

const url=process.env.SPLITLEDGER_TEST_DATABASE_URL;
test("real PostgreSQL: isolated tenants, roles, atomic events and idempotency", {skip:!url}, async()=>{
  const {Pool}=await import("pg");
  const target=new URL(url);
  assert.equal(target.pathname,"/splitledger_test","Use a fresh disposable database only");
  const admin=new Pool({connectionString:url,max:1});
  let runtime;
  try{
    assert.equal((await admin.query("SELECT current_database() AS name")).rows[0].name,"splitledger_test");
    const migrator=await admin.connect();
    try{assert.deepEqual(await applyLedgerMigrations(migrator),{applied:5,total:5});assert.deepEqual(await applyLedgerMigrations(migrator),{applied:0,total:5});}finally{migrator.release();}
    await admin.query("CREATE ROLE sl_test_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'sl-disposable-ci-only'");
    await admin.query("GRANT USAGE ON SCHEMA public TO sl_test_runtime; GRANT SELECT ON sl_tenants,sl_memberships,sl_api_credentials,sl_schema_migrations TO sl_test_runtime; GRANT SELECT,INSERT,UPDATE ON sl_invoices TO sl_test_runtime; GRANT SELECT,INSERT ON sl_payment_events TO sl_test_runtime; GRANT SELECT,INSERT,UPDATE ON sl_monitor_observations,sl_browser_sessions,sl_wallet_challenges,sl_verified_wallets TO sl_test_runtime");
    target.username="sl_test_runtime";target.password="sl-disposable-ci-only";
    runtime=new Pool({connectionString:target.href,max:2});
    assert.equal(await checkLedgerRuntime(runtime),"ready");
    assert.equal(await checkLedgerRuntime(admin),"unsafe_role");
    await admin.query("GRANT DELETE ON sl_payment_events TO sl_test_runtime");
    assert.equal(await checkLedgerRuntime(runtime),"unsafe_role");
    await admin.query("REVOKE DELETE ON sl_payment_events FROM sl_test_runtime");
    const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
    for(const tenant of [a,b]){
      await admin.query("INSERT INTO sl_tenants(id,name) VALUES($1,$2)",[tenant,tenant]);
      await admin.query("INSERT INTO sl_memberships(tenant_id,subject,role) VALUES($1,'operator','operator'),($1,'viewer','viewer')",[tenant]);
    }
    async function issue(tenant,subject,expired=false){
      const c=createLedgerCredential(tenant);
      await admin.query("INSERT INTO sl_api_credentials(tenant_id,id,subject,secret_digest,created_at,expires_at) VALUES($1,$2,$3,$4,now()-interval '2 days',now()+$5::interval)",[tenant,c.id,subject,c.secretDigest,expired?"-1 day":"1 day"]);
      return "Bearer "+c.token;
    }
    const authA=await issue(a,"operator"),authB=await issue(b,"operator"),viewer=await issue(a,"viewer");
    const ownerClient=await admin.connect();let org;
    try{org=await provisionOrganization(ownerClient,"Example Organization","owner-1");}finally{ownerClient.release();}
    const ownerToken=await openBrowserSession(runtime,org.accessKey);
    assert.equal((await browserIdentity(runtime,ownerToken)).organization,"Example Organization");
    assert.equal((await browserIdentity(runtime,ownerToken)).role,"owner");
    const sessionA=await openBrowserSession(runtime,authA.slice(7));
    assert.equal((await browserIdentity(runtime,sessionA)).tenantId,a);
    await assert.rejects(browserIdentity(runtime,sessionA.replace(a,b)));
    await assert.rejects(openBrowserSession(runtime,(await issue(a,"operator",true)).slice(7)));
    assert.equal(await withBrowserSession(runtime,sessionA,async client=>(await client.query("SELECT id FROM sl_browser_sessions WHERE tenant_id=$1",[b])).rowCount),0);
    const fixture=signingFixture();
    await assert.rejects(createWalletChallenge(runtime,sessionA,fixture.addressHex,"https://splitledger.example"));
    const challenge=await createWalletChallenge(runtime,ownerToken,fixture.addressHex,"https://splitledger.example");
    const walletProof={challengeId:challenge.challengeId,...fixture.proof(challenge.payloadHex)};
    const otherSession=await openBrowserSession(runtime,org.accessKey);
    await assert.rejects(confirmWalletChallenge(runtime,otherSession,walletProof));
    await assert.rejects(confirmWalletChallenge(runtime,ownerToken,{...walletProof,signature:"ff"}));
    const attempts=await Promise.allSettled([confirmWalletChallenge(runtime,ownerToken,walletProof),confirmWalletChallenge(runtime,ownerToken,walletProof)]);
    assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
    const wallets=await listVerifiedWallets(runtime,ownerToken);
    assert.equal(wallets.length,1);assert.equal(wallets[0].payment_key_hash,fixture.addressHex.slice(2));
    assert.deepEqual(await listVerifiedWallets(runtime,sessionA),[]);
    await assert.rejects(revokeVerifiedWallet(runtime,sessionA,wallets[0].id));
    const expired=await createWalletChallenge(runtime,ownerToken,fixture.addressHex,"https://splitledger.example");
    await admin.query("UPDATE sl_wallet_challenges SET created_at=now()-interval '10 minutes',expires_at=now()-interval '1 minute' WHERE id=$1",[expired.challengeId]);
    await assert.rejects(confirmWalletChallenge(runtime,ownerToken,{challengeId:expired.challengeId,...fixture.proof(expired.payloadHex)}));
    const orgId="33333333-3333-4333-8333-333333333333";
    const orgDraft={id:orgId,reference:"Enterprise invoice",agencyLovelace:"1000000",collaboratorLovelace:"2000000",agencyAddress:toPaymentAddress(fixture.addressHex),collaboratorAddress:toPaymentAddress(signingFixture().addressHex)};
    await assert.rejects(createOrganizationDraft(runtime,sessionA,orgDraft));
    assert.equal((await createOrganizationDraft(runtime,ownerToken,orgDraft)).state,"draft");
    assert.equal((await createOrganizationDraft(runtime,ownerToken,orgDraft)).id,orgId);
    await assert.rejects(createOrganizationDraft(runtime,ownerToken,{...orgDraft,reference:"conflict"}));
    const orgOutput="e".repeat(64)+"#0";
    const orgObserved={reference:orgOutput,state:"issued",consumedBy:null,agencyAddress:orgDraft.agencyAddress,collaboratorAddress:orgDraft.collaboratorAddress,agencyAmount:orgDraft.agencyLovelace,collaboratorAmount:orgDraft.collaboratorLovelace};
    await assert.rejects(attachOrganizationInvoice(runtime,ownerToken,{id:orgId,invoiceOutput:orgOutput},async()=>({...orgObserved,agencyAmount:"42"})));
    assert.equal((await attachOrganizationInvoice(runtime,ownerToken,{id:orgId,invoiceOutput:orgOutput},async()=>orgObserved)).state,"issued");
    assert.equal((await attachOrganizationInvoice(runtime,ownerToken,{id:orgId,invoiceOutput:orgOutput},async()=>assert.fail("replay must not call chain"))).version,"2");
    assert.deepEqual(await listOrganizationPayments(runtime,sessionA),[]);
    await assert.rejects(refreshOrganizationPayment(runtime,sessionA,{id:orgId},async()=>assert.fail("foreign chain access")));
    const orgEvidence={network:"preprod",invoiceOutput:orgOutput,paymentHash:"f".repeat(64),blockHash:"e".repeat(64),evidenceDigest:"d".repeat(64),confirmations:8,agency:{address:orgDraft.agencyAddress,invoicedLovelace:orgDraft.agencyLovelace},collaborator:{address:orgDraft.collaboratorAddress,invoicedLovelace:orgDraft.collaboratorLovelace}};
    const orgSettled={...orgObserved,state:"verified",consumedBy:orgEvidence.paymentHash,evidence:orgEvidence};
    assert.equal((await refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>orgSettled)).state,"confirming");
    assert.equal((await refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>orgSettled)).state,"verified");
    assert.equal((await refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>{throw Error("outage")})).observation,"provider_unavailable");
    let finishOlder,beginOlder;
    const olderStarted=new Promise(resolve=>{beginOlder=resolve;});
    const older=refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>{beginOlder();await new Promise(resolve=>{finishOlder=resolve;});return orgSettled;});
    await olderStarted;
    try{assert.equal((await refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>{throw Error("new outage")})).observation,"provider_unavailable");}
    finally{finishOlder();}
    await assert.rejects(older,/observation changed/);
    assert.equal((await listOrganizationPayments(runtime,ownerToken))[0].observation,"provider_unavailable");
    await revokeVerifiedWallet(runtime,ownerToken,wallets[0].id);
    await assert.rejects(createOrganizationDraft(runtime,ownerToken,{...orgDraft,id:"44444444-4444-4444-8444-444444444444"}));
    assert.ok((await listVerifiedWallets(runtime,ownerToken))[0].revoked_at);
    await closeBrowserSession(runtime,ownerToken);
    await assert.rejects(browserIdentity(runtime,ownerToken));
    const draft={reference:"A",agencyLovelace:"100",collaboratorLovelace:"200"};
    const invoice=await createLedgerDraft(runtime,authA,draft);
    assert.equal((await listLedgerInvoices(runtime,authA)).length,1);
    assert.equal((await listLedgerInvoices(runtime,authB)).length,0);
    assert.equal((await listLedgerInvoices(runtime,viewer)).length,1);
    await assert.rejects(createLedgerDraft(runtime,viewer,draft));
    await assert.rejects(listLedgerInvoices(runtime,await issue(a,"operator",true)));
    await assert.rejects(listLedgerInvoices(runtime,authA.replace(a,b)));
    const direct=await runtime.connect();
    try{
      assert.equal((await direct.query("SELECT id FROM sl_invoices")).rowCount,0);
      await direct.query("BEGIN");
      await direct.query("SELECT set_config('splitledger.tenant_id',$1,true)",[b]);
      assert.equal((await direct.query("SELECT id FROM sl_invoices WHERE id=$1",[invoice.id])).rowCount,0);
      await direct.query("ROLLBACK");
    }finally{direct.release();}
    const actor={tenantId:a,subject:"operator"};
    let enterLease,releaseLease;
    const entered=new Promise(resolve=>{enterLease=resolve;});
    const pending=withMonitorLease(runtime,actor,async()=>{enterLease();await new Promise(resolve=>{releaseLease=resolve;});return "leader";});
    await entered;
    try{assert.equal(await withMonitorLease(runtime,actor,async()=>assert.fail("duplicate worker")),null);}
    finally{releaseLease();}
    assert.equal(await pending,"leader");
    assert.equal(await withMonitorLease(runtime,actor,async()=>"reacquired"),"reacquired");
    const evidence={network:"preprod",invoiceOutput:"a".repeat(64)+"#0"};
    const event={invoiceId:invoice.id,idempotencyKey:"issue-1",kind:"issuance_submitted",evidence};
    const results=await Promise.all([recordPaymentEvent(runtime,actor,event,8),recordPaymentEvent(runtime,actor,event,8)]);
    assert.equal(results.filter(r=>!r.replayed).length,1);
    assert.equal(results.filter(r=>r.replayed).length,1);
    await assert.rejects(recordPaymentEvent(runtime,actor,{...event,evidence:{...evidence,other:true}},8));
    assert.equal((await listLedgerInvoices(runtime,authA))[0].version,"1");
    const events=await admin.query("SELECT count(*)::int AS n FROM sl_payment_events WHERE tenant_id=$1",[a]);
    assert.equal(events.rows[0].n,1);
    await assert.rejects(admin.query("UPDATE sl_payment_events SET kind='issuance_observed'"));
    await admin.query("UPDATE sl_invoices SET agency_address='agency',collaborator_address='collaborator' WHERE tenant_id=$1 AND id=$2",[a,invoice.id]);
    const current={reference:evidence.invoiceOutput,state:"issued",consumedBy:null,agencyAddress:"agency",collaboratorAddress:"collaborator",agencyAmount:"100",collaboratorAmount:"200"};
    assert.deepEqual(await monitorTenant(runtime,actor,{inspect:async()=>current}),[{id:invoice.id,status:"issued"}]);
    const proof={...evidence,paymentHash:"b".repeat(64),blockHash:"c".repeat(64),evidenceDigest:"d".repeat(64),confirmations:2,agency:{address:"agency",invoicedLovelace:"100"},collaborator:{address:"collaborator",invoicedLovelace:"200"}};
    const settled={...current,state:"verified",consumedBy:proof.paymentHash,evidence:proof};
    assert.equal((await monitorTenant(runtime,actor,{inspect:async()=>settled}))[0].status,"confirming");
    proof.confirmations=8;
    assert.equal((await monitorTenant(runtime,actor,{inspect:async()=>settled}))[0].status,"verified");
    assert.equal((await listLedgerInvoices(runtime,authA))[0].state,"verified");
    assert.equal((await monitorTenant(runtime,actor,{inspect:async()=>{throw Error("provider outage")}}))[0].status,"provider_unavailable");
    assert.equal((await listLedgerInvoices(runtime,authA))[0].state,"verified");
    assert.deepEqual(await monitorTenant(runtime,{tenantId:b,subject:"operator"},{inspect:async()=>assert.fail("foreign invoice")}),[]);
    await admin.query("UPDATE sl_api_credentials SET revoked_at=now() WHERE tenant_id=$1",[a]);
    await assert.rejects(listLedgerInvoices(runtime,authA));
    await assert.rejects(browserIdentity(runtime,sessionA));
  }finally{if(runtime)await runtime.end();await admin.end();}
});

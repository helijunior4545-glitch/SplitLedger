import { importInvoiceBatch,readInvoiceBatches } from "./invoice-batches.js";
import { acknowledgePosting } from "./financial-postings.js";
import { readWalletTreasury } from "./wallet-treasury.js";
import test from "node:test";
import assert from "node:assert/strict";
import { manageCredential } from "./credential-admin.js";
import { verifyAuthenticatedHttp } from "./authenticated-http-fixture.js";
import { inspectBootstrap,applyBootstrap } from "./operational-bootstrap.js";
import { applyLedgerMigrations } from "./ledger-migrations.js";
import { checkLedgerRuntime } from "./database-runtime.js";
import { provisionOrganization,openBrowserSession,browserIdentity,closeBrowserSession,withBrowserSession } from "./enterprise-identity.js";
import { createWalletChallenge,confirmWalletChallenge,listVerifiedWallets,revokeVerifiedWallet } from "./wallet-ownership.js";
import { requeueWebhook } from "./webhook-recovery.js";
import { claimWebhook,finishWebhook } from "./webhook-delivery.js";
import { withLedgerAccess } from "./ledger-auth.js";
import { readOperations,readInvoiceAudit } from "./financial-operations.js";
import { prepareOrganizationIssue,createOrganizationDraft,attachOrganizationInvoice,refreshOrganizationPayment,listOrganizationPayments,toPaymentAddress } from "./organization-payments.js";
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
    await admin.query("CREATE ROLE sl_test_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'sl-disposable-ci-only'");
    const migrator=await admin.connect();
    try{
      const config={database:"splitledger_test",role:"sl_test_runtime"};
      const plan=await inspectBootstrap(migrator,config);
      assert.equal(plan.pending,11);
      assert.equal((await migrator.query("SELECT to_regclass('public.sl_schema_migrations') AS table_name")).rows[0].table_name,null);
      await assert.rejects(applyBootstrap(migrator,{...config,database:"wrong_database"}));
      assert.equal((await applyBootstrap(migrator,config)).applied,11);
      assert.equal((await applyBootstrap(migrator,config)).applied,0);
      await migrator.query("GRANT DELETE ON sl_payment_events TO sl_test_runtime");
      await assert.rejects(applyBootstrap(migrator,config),/Unexpected runtime privileges/);
      await migrator.query("REVOKE DELETE ON sl_payment_events FROM sl_test_runtime");
      assert.deepEqual(await applyLedgerMigrations(migrator),{applied:0,total:11});
    }finally{migrator.release();}
    target.username="sl_test_runtime";target.password="sl-disposable-ci-only";
    runtime=new Pool({connectionString:target.href,max:2});
    assert.equal(await checkLedgerRuntime(runtime),"ready");
    assert.equal(await checkLedgerRuntime(admin),"unsafe_role");
    await admin.query("GRANT DELETE ON sl_payment_events TO sl_test_runtime");
    assert.equal(await checkLedgerRuntime(runtime),"unsafe_role");
    await admin.query("REVOKE DELETE ON sl_payment_events FROM sl_test_runtime");
    await admin.query("REVOKE SELECT ON sl_invoice_batches FROM sl_test_runtime");
    assert.equal(await checkLedgerRuntime(runtime),"unsafe_role");
    await admin.query("GRANT SELECT ON sl_invoice_batches TO sl_test_runtime");
    assert.equal(await checkLedgerRuntime(runtime),"ready");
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
    const orgDraft={id:orgId,reference:"Enterprise invoice",customerReference:"customer-42",orderReference:"order-101",agencyLovelace:"1000000",collaboratorLovelace:"2000000",agencyAddress:toPaymentAddress(fixture.addressHex),collaboratorAddress:toPaymentAddress(signingFixture().addressHex)};
    await assert.rejects(createOrganizationDraft(runtime,sessionA,orgDraft));
    assert.equal((await createOrganizationDraft(runtime,ownerToken,orgDraft)).state,"draft");
    assert.equal((await createOrganizationDraft(runtime,ownerToken,orgDraft)).id,orgId);
    await assert.rejects(createOrganizationDraft(runtime,ownerToken,{...orgDraft,reference:"conflict"}));
    await assert.rejects(createOrganizationDraft(runtime,ownerToken,{...orgDraft,orderReference:"conflict"}));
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
    const delivery=await claimWebhook(runtime,org.tenantId);
    assert.equal(delivery.payload.type,"payment.confirmed");
    assert.equal(delivery.payload.evidenceDigest,orgEvidence.evidenceDigest);
    assert.equal(await claimWebhook(runtime,org.tenantId),null);
    assert.equal(await claimWebhook(runtime,b),null);
    assert.equal(await finishWebhook(runtime,org.tenantId,delivery,false),"pending");
    assert.equal(await claimWebhook(runtime,org.tenantId),null);
    await admin.query("UPDATE sl_webhook_outbox SET next_attempt_at=now()-interval '1 second' WHERE tenant_id=$1",[org.tenantId]);
    const retry=await claimWebhook(runtime,org.tenantId);
    assert.equal(retry.payload.id,delivery.payload.id);
    assert.equal(retry.attempts,2);
    assert.equal(await finishWebhook(runtime,org.tenantId,delivery,true),null);
    await assert.rejects(requeueWebhook(runtime,ownerToken,{invoiceId:orgId,sequence:retry.sequence,confirm:true},()=>[{tenantId:org.tenantId}]));
    await assert.rejects(requeueWebhook(runtime,sessionA,{invoiceId:orgId,sequence:retry.sequence,confirm:true},()=>[{tenantId:a}]));
    // Advance the retry counter in the disposable fixture, then exhaust via real claim/finish.
    await assert.rejects(requeueWebhook(runtime,ownerToken,{invoiceId:orgId,sequence:retry.sequence,confirm:true},()=>[]));
    assert.equal(await finishWebhook(runtime,org.tenantId,retry,false),"pending");
    await admin.query("UPDATE sl_webhook_outbox SET attempts=7,next_attempt_at=now()-interval '1 second' WHERE tenant_id=$1",[org.tenantId]);
    const exhausted=await claimWebhook(runtime,org.tenantId);
    assert.equal(exhausted.attempts,8);
    assert.equal(await finishWebhook(runtime,org.tenantId,exhausted,false),"dead");
    const requeueInput={invoiceId:orgId,sequence:retry.sequence,confirm:true};
    const approved=()=>[{tenantId:org.tenantId}];
    const recoveryRace=await Promise.allSettled([requeueWebhook(runtime,ownerToken,requeueInput,approved),requeueWebhook(runtime,ownerToken,requeueInput,approved)]);
    assert.equal(recoveryRace.filter(x=>x.status==="fulfilled").length,1);
    const recovered=await claimWebhook(runtime,org.tenantId);
    assert.equal(recovered.payload.id,delivery.payload.id);
    assert.equal(recovered.attempts,1);
    assert.equal(await finishWebhook(runtime,org.tenantId,exhausted,true),null);
    assert.equal(await finishWebhook(runtime,org.tenantId,recovered,true),"delivered");
    const recoveredAudit=await readInvoiceAudit(runtime,ownerToken,orgId);
    assert.equal(recoveredAudit.deliveries[0].recoveries,1);
    assert.equal(recoveredAudit.recoveries[0].previous_attempts,8);
    await assert.rejects(requeueWebhook(runtime,ownerToken,requeueInput,approved));
    assert.equal(await claimWebhook(runtime,org.tenantId),null);
    const viaBearer=(pool,header,operation)=>withLedgerAccess(pool,header,["owner","operator","viewer"],operation);
    assert.equal((await readOperations(runtime,"Bearer "+org.accessKey,new URLSearchParams(),viaBearer)).summary.total_count,"1");
    await assert.rejects(readInvoiceAudit(runtime,authA,orgId,viaBearer));
    await verifyAuthenticatedHttp(runtime,{org,foreignHeader:authA,viewerHeader:viewer,invoiceId:orgId,fixture});
    const overview=await readOperations(runtime,ownerToken,new URLSearchParams());
    assert.equal(overview.summary.total_count,"1");
    assert.equal(overview.rows[0].posting_status,"posted");
    assert.equal(overview.summary.verified_lovelace,"3000000");
    assert.equal(overview.summary.agency_verified_lovelace,"1000000");
    assert.equal(overview.summary.collaborator_verified_lovelace,"2000000");
    assert.equal(overview.summary.agency_pending_lovelace,"0");
    assert.equal(overview.summary.collaborator_pending_lovelace,"0");
    assert.deepEqual(overview.deliveries,{pending:"0",sending:"0",delivered:"1",dead:"0"});
    assert.deepEqual(overview.wallets,{active:"1",revoked:"0"});
    const treasury = await readWalletTreasury(runtime, ownerToken, wallets[0].id, () => ({
      async get(path) {
        assert.equal(path, "/addresses/" + orgDraft.agencyAddress);
        return {amount: [{unit: "lovelace", quantity: "9007199254740993"}]};
      },
    }));
    assert.equal(treasury.balance.lovelace, "9007199254740993");
    assert.equal(treasury.verifiedLovelace, "1000000");
    assert.equal(treasury.pendingLovelace, "0");
    assert.equal(treasury.receipts[0].lovelace, "1000000");
    assert.equal(treasury.receipts[0].reference, overview.rows[0].reference);
    const unavailable = await readWalletTreasury(runtime, ownerToken, wallets[0].id, () => { throw Error("Offline"); });
    assert.equal(unavailable.balance.state, "unavailable");
    assert.equal(unavailable.verifiedLovelace, treasury.verifiedLovelace);
    await assert.rejects(readWalletTreasury(runtime, sessionA, wallets[0].id, () => {
      assert.fail("A foreign binding must never reach the provider");
    }), {status: 404});
    const isolatedOverview=await readOperations(runtime,sessionA,new URLSearchParams());
    assert.equal(isolatedOverview.summary.agency_verified_lovelace,"0");
    assert.equal(isolatedOverview.deliveries.delivered,"0");
    assert.equal(isolatedOverview.wallets.active,"0");
    assert.equal(overview.summary.recent_lovelace,"0");
    assert.equal(overview.summary.attention_count,"1");
    assert.deepEqual(overview.exceptions,{provider_unavailable:"1"});
    assert.deepEqual(isolatedOverview.exceptions,{});
    assert.equal(overview.rows[0].exception_reason,"provider_unavailable");
    const outagePage=await readOperations(runtime,ownerToken,new URLSearchParams("filter=attention&reason=provider_unavailable"));
    assert.deepEqual(outagePage.rows.map(row=>row.id),[orgId]);
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams("filter=attention&reason=not_found"))).rows.length,0);
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams("filter=attention"))).rows[0].id,orgId);
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams("filter=draft"))).rows.length,0);
    assert.equal((await readOperations(runtime,sessionA,new URLSearchParams())).summary.total_count,"0");
    const audit=await readInvoiceAudit(runtime,ownerToken,orgId);
    assert.deepEqual(audit.events.map(e=>e.kind),["issuance_submitted","issuance_observed","settlement_observed","confirmation_reached"]);
    assert.equal(audit.events.at(-1).evidence.evidenceDigest,orgEvidence.evidenceDigest);
    assert.deepEqual(audit.invoice.expectedPayouts,{
      agency:{address:orgDraft.agencyAddress,lovelace:orgDraft.agencyLovelace},
      collaborator:{address:orgDraft.collaboratorAddress,lovelace:orgDraft.collaboratorLovelace},
    });
    await assert.rejects(readInvoiceAudit(runtime,sessionA,orgId));
    await assert.rejects(readOperations(runtime,sessionA,new URLSearchParams("cursor="+orgId)));
    assert.equal((await refreshOrganizationPayment(runtime,ownerToken,{id:orgId},async()=>orgSettled)).observation,"verified");
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams())).summary.recent_lovelace,"3000000");
    await admin.query("UPDATE sl_monitor_observations SET checked_at=now()-interval '6 minutes' WHERE tenant_id=$1 AND invoice_id=$2",[org.tenantId,orgId]);
    const staleOverview=await readOperations(runtime,ownerToken,new URLSearchParams());
    assert.equal(staleOverview.summary.recent_lovelace,"0");
    assert.deepEqual(staleOverview.exceptions,{stale_observation:"1"});
    assert.equal(staleOverview.rows[0].state,"verified");
    await createOrganizationDraft(runtime,ownerToken,{...orgDraft,id:"55555555-5555-4555-8555-555555555555",reference:"Second invoice"});
    const pageOne=await readOperations(runtime,ownerToken,new URLSearchParams("limit=1"));
    assert.equal(pageOne.summary.total_count,"2");assert.ok(pageOne.nextCursor);
    const pageTwo=await readOperations(runtime,ownerToken,new URLSearchParams("limit=1&cursor="+pageOne.nextCursor));
    assert.notEqual(pageOne.rows[0].id,pageTwo.rows[0].id);assert.equal(pageTwo.nextCursor,null);
    assert.deepEqual(pageOne.summary,pageTwo.summary);
    const paged=[...pageOne.rows,...pageTwo.rows];
    assert.deepEqual(paged,(await readOperations(runtime,ownerToken,new URLSearchParams())).rows);
    assert.equal(paged.find(row=>row.id===orgId).posting_status,"posted");
    assert.equal(paged.find(row=>row.id!==orgId).prepared_issuance,false);
    const secondId="55555555-5555-4555-8555-555555555555";
    const prepared={tx:"abcd",txHash:"9".repeat(64),invoiceReference:"9".repeat(64)+"#0",feeLovelace:"200000"};
    let builds=0;
    const builder=async(data,address)=>{
      builds++;
      assert.equal(data.agencyAmount,orgDraft.agencyLovelace);
      assert.equal(data.collaboratorAmount,orgDraft.collaboratorLovelace);
      assert.equal(data.collaboratorAddress,orgDraft.collaboratorAddress);
      assert.equal(address,orgDraft.agencyAddress);
      return prepared;
    };
    await assert.rejects(prepareOrganizationIssue(runtime,sessionA,{id:secondId},async()=>assert.fail("foreign build")));
    const firstIssue=await prepareOrganizationIssue(runtime,ownerToken,{id:secondId,agencyAmount:"999"},builder);
    assert.equal(firstIssue.resumed,false);
    const resumed=await prepareOrganizationIssue(runtime,ownerToken,{id:secondId},async()=>assert.fail("must reuse"));
    assert.equal(resumed.resumed,true);
    assert.equal(resumed.tx,prepared.tx);
    assert.equal(builds,1);
    const preparedAudit=await readInvoiceAudit(runtime,ownerToken,secondId);
    assert.equal(preparedAudit.invoice.state,"issuing");
    assert.equal(preparedAudit.events.length,1);
    assert.equal(preparedAudit.events[0].kind,"issuance_prepared");
    const preparedOverview=await readOperations(runtime,ownerToken,new URLSearchParams());
    assert.equal(preparedOverview.summary.issuing_count,"1");
    assert.equal(preparedOverview.summary.agency_pending_lovelace,"0");
    assert.equal(preparedOverview.summary.collaborator_pending_lovelace,"0");
    const row={reference:"Batch delivery",customerReference:"BUYER-42",orderReference:"BATCH-001",
      collaboratorAddress:orgDraft.collaboratorAddress,agencyLovelace:"3000000",collaboratorLovelace:"1200000"};
    const secondRow={...row,orderReference:"BATCH-002"};
    const batchInput={label:"December close",agencyAddress:orgDraft.agencyAddress,rows:[row,secondRow]};
    const [batch,retryBatch]=await Promise.all([
      importInvoiceBatch(runtime,ownerToken,batchInput),
      importInvoiceBatch(runtime,ownerToken,{...batchInput,rows:[secondRow,row]}),
    ]);
    assert.deepEqual(batch,retryBatch);
    const snapshot=await readInvoiceBatches(runtime,ownerToken,batch.id);
    assert.equal(snapshot.rows.length,2);
    assert.deepEqual(snapshot.rows.map(r=>r.order_reference),["BATCH-001","BATCH-002"]);
    assert.ok(snapshot.rows.every(r=>r.state==="draft"&&r.exception_reason===null));
    assert.ok(Number.isFinite(Date.parse(snapshot.asOf)));
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams({invoice:snapshot.rows[0].id}))).rows.length,1);
    assert.deepEqual(await readInvoiceBatches(runtime,sessionA,null),[]);
    await assert.rejects(readInvoiceBatches(runtime,sessionA,batch.id),{status:404});
    await assert.rejects(importInvoiceBatch(runtime,ownerToken,{...batchInput,label:"Rejected close",rows:[
      {...row,orderReference:"UNCOMMITTED"}, {...secondRow,agencyLovelace:"9999999"},
    ]}),{status:409});
    assert.equal((await readInvoiceBatches(runtime,ownerToken,null)).length,1);
    assert.ok(!(await listOrganizationPayments(runtime,ownerToken)).some(invoice=>invoice.order_reference==="UNCOMMITTED"));
    await revokeVerifiedWallet(runtime,ownerToken,wallets[0].id);
    await assert.rejects(prepareOrganizationIssue(runtime,ownerToken,{id:secondId},builder));
    await assert.rejects(createOrganizationDraft(runtime,ownerToken,{...orgDraft,id:"44444444-4444-4444-8444-444444444444"}));
    assert.ok((await listVerifiedWallets(runtime,ownerToken))[0].revoked_at);
    await recordPaymentEvent(runtime, {tenantId:org.tenantId,subject:"owner-1"}, {
      invoiceId:orgId,idempotencyKey:"test-confirmed-rollback",kind:"rollback_observed",evidence:orgEvidence,
    },8);
    const rolledBackAudit=await readInvoiceAudit(runtime,ownerToken,orgId);
    assert.equal(rolledBackAudit.posting.externalReference,"ERP-412");
    assert.equal(rolledBackAudit.posting.needsReview,true);
    assert.equal((await readOperations(runtime,ownerToken,new URLSearchParams("filter=rolled_back"))).rows[0].posting_status,"review");
    await assert.rejects(acknowledgePosting(runtime,"Bearer "+org.accessKey,{
      invoiceId:orgId,sequence:rolledBackAudit.posting.sequence,evidenceDigest:orgEvidence.evidenceDigest,externalReference:"ERP-412",
    }),{status:409});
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
    const credentialClient=await admin.connect();let replacement;
    try{
      await assert.rejects(manageCredential(credentialClient,{tenantId:b,action:"issue",subject:"missing"}));
      replacement=await manageCredential(credentialClient,{tenantId:a,action:"issue",subject:"viewer"});
      assert.equal(replacement.role,"viewer");
      const listed=await manageCredential(credentialClient,{tenantId:a,action:"list"});
      assert.ok(listed.credentials.some(c=>c.id===replacement.credentialId));
      assert.ok(!JSON.stringify(listed).includes(replacement.accessKey));
      assert.ok(!JSON.stringify(listed).includes("secret_digest"));
      await assert.rejects(manageCredential(credentialClient,{tenantId:b,action:"revoke",credentialId:replacement.credentialId}));
    }finally{credentialClient.release();}
    const replacementSession=await openBrowserSession(runtime,replacement.accessKey);
    assert.equal((await browserIdentity(runtime,replacementSession)).role,"viewer");
    assert.equal((await listLedgerInvoices(runtime,"Bearer "+replacement.accessKey)).length,1);
    await assert.rejects(createLedgerDraft(runtime,"Bearer "+replacement.accessKey,draft));
    const unprivileged=await runtime.connect();
    try{await assert.rejects(manageCredential(unprivileged,{tenantId:a,action:"issue",subject:"viewer"}));}finally{unprivileged.release();}
    const revoker=await admin.connect();
    try{
      const revoked=await manageCredential(revoker,{tenantId:a,action:"revoke",credentialId:replacement.credentialId});
      const replay=await manageCredential(revoker,{tenantId:a,action:"revoke",credentialId:replacement.credentialId});
      assert.equal(String(revoked.revokedAt),String(replay.revokedAt));
    }finally{revoker.release();}
    await assert.rejects(browserIdentity(runtime,replacementSession));
    await assert.rejects(listLedgerInvoices(runtime,"Bearer "+replacement.accessKey));
    await admin.query("UPDATE sl_api_credentials SET revoked_at=now() WHERE tenant_id=$1",[a]);
    await assert.rejects(listLedgerInvoices(runtime,authA));
    await assert.rejects(browserIdentity(runtime,sessionA));
  }finally{if(runtime)await runtime.end();await admin.end();}
});

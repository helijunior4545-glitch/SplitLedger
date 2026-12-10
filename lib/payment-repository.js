import { advancePayment } from "./payment-state.js";

// pool: a PostgreSQL-compatible Pool supplied by the runtime.
// actor.subject MUST originate from verified authentication, never JSON input.
// evidence MUST originate from the trusted chain verifier, never a client claim.
// HTTP callers must verify chain observations independently.
export async function recordPaymentEvent(pool, actor, input, minimumConfirmations) {
  if (typeof actor?.subject !== "string" || !actor.subject || typeof actor.tenantId !== "string" ||
      typeof input?.invoiceId !== "string" || typeof input.idempotencyKey !== "string" ||
      !input.idempotencyKey || input.idempotencyKey.length > 160) throw new Error("Invalid ledger context");
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('splitledger.tenant_id', $1, true)", [actor.tenantId]);
    const result=await appendPaymentEvent(client,actor,input,minimumConfirmations);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

// Internal transaction helper: caller has authenticated the actor and set tenant scope.
export async function appendPaymentEvent(client,actor,input,minimumConfirmations) {
  const args = [actor.tenantId,input.invoiceId];
  const member = await client.query("SELECT role FROM sl_memberships WHERE tenant_id=$1 AND subject=$2", [actor.tenantId,actor.subject]);
  if (!["owner","operator"].includes(member.rows[0]?.role)) throw new Error("Ledger access denied");
  const locked = await client.query("SELECT * FROM sl_invoices WHERE tenant_id=$1 AND id=$2 FOR UPDATE", args);
  const invoice = locked.rows[0];
  if (!invoice) throw new Error("Invoice not found");
  const payload = JSON.stringify(input.evidence);
  const existing = await client.query(
    "SELECT kind, evidence = $4::jsonb AS same, sequence FROM sl_payment_events WHERE tenant_id=$1 AND invoice_id=$2 AND idempotency_key=$3",
    [...args,input.idempotencyKey,payload]);
  if (existing.rows.length) {
    if (existing.rows[0].kind !== input.kind || !existing.rows[0].same) throw new Error("Idempotency conflict");
    return { state: invoice.state, version: String(invoice.version), replayed: true };
  }
  if (input.expectedVersion !== undefined && String(invoice.version) !== String(input.expectedVersion)) {
    throw new Error("Stale invoice observation");
  }
  const state = advancePayment(invoice.state,input.kind,input.evidence,minimumConfirmations);
  const e = input.evidence;
  if (invoice.invoice_output && invoice.invoice_output !== e.invoiceOutput) throw new Error("Invoice output mismatch");
  if (["confirmation_reached","rollback_observed"].includes(input.kind) && invoice.payment_hash !== e.paymentHash) {
    throw new Error("Payment hash mismatch");
  }
  if (["settlement_observed","confirmation_reached"].includes(input.kind) &&
      (e.agency?.invoicedLovelace !== String(invoice.agency_lovelace) ||
       e.collaborator?.invoicedLovelace !== String(invoice.collaborator_lovelace) ||
       !invoice.agency_address || !invoice.collaborator_address ||
       e.agency?.address !== invoice.agency_address || e.collaborator?.address !== invoice.collaborator_address)) {
    throw new Error("Verified payouts do not match the registered invoice");
  }
  const paymentHash = ["settlement_observed","cancellation_observed"].includes(input.kind) ? e.paymentHash : invoice.payment_hash;
  const updated = await client.query(
    "UPDATE sl_invoices SET state=$3, invoice_output=$4, payment_hash=$5, version=version+1, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING version",
    [...args,state,e.invoiceOutput,paymentHash]);
  const version = String(updated.rows[0].version);
  await client.query(
    "INSERT INTO sl_payment_events (tenant_id,invoice_id,sequence,idempotency_key,kind,evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
    [...args,version,input.idempotencyKey,input.kind,payload]);
  return { state, version, replayed: false };
}

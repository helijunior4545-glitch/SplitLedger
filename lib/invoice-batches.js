import { createHash } from "node:crypto";
import { withBrowserSession } from "./enterprise-identity.js";
import { AccessDenied } from "./ledger-auth.js";
import { organizationDraftTerms, PaymentError, storeOrganizationDraft } from "./organization-payments.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const key = value => {
  const hash = createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return hash.slice(0,8)+"-"+hash.slice(8,12)+"-8"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
};

export function importInvoiceBatch(pool, token, input) {
  const label = typeof input?.label === "string" ? input.label.trim() : "";
  if (!label || label.length > 120 || /[\x00-\x1f\x7f]/.test(label) ||
      !Array.isArray(input.rows) || !input.rows.length || input.rows.length > 100) {
    throw new PaymentError("Enter a batch name and between 1 and 100 invoice rows.");
  }
  return withBrowserSession(pool, token, async (client, actor) => {
    if (!["owner","operator"].includes(actor.role)) throw new AccessDenied();
    const orders = new Set();
    const drafts = input.rows.map((row, index) => {
      try {
        const order = typeof row?.orderReference === "string" ? row.orderReference.trim() : "";
        if (!order || orders.has(order)) throw new PaymentError("Order references must be present and unique within the file.");
        orders.add(order);
        if (!/^\d{1,16}$/.test(row.agencyLovelace) || !/^\d{1,16}$/.test(row.collaboratorLovelace) ||
            typeof row.agencyLovelace !== "string" || typeof row.collaboratorLovelace !== "string") {
          throw new PaymentError("Use whole lovelace amounts.");
        }
        return organizationDraftTerms({...row, id:key(["batch-order",actor.tenantId,order]), agencyAddress:input.agencyAddress});
      } catch (error) {
        if (error instanceof PaymentError) throw new PaymentError("Row "+(index+2)+": "+error.message,error.status);
        throw error;
      }
    }).sort((a,b)=>a.id.localeCompare(b.id));
    // Stable identity makes retries and reordered copies of the same file converge.
    const id = key(["invoice-batch",actor.tenantId,label,drafts.map(draft=>draft.id)]);
    await client.query(`INSERT INTO sl_invoice_batches(tenant_id,id,label,subject)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[actor.tenantId,id,label,actor.subject]);
    for (const draft of drafts) {
      try {
        await storeOrganizationDraft(client,actor,draft);
      } catch (error) {
        if (error instanceof PaymentError) throw new PaymentError("Order "+draft.order+": "+error.message,error.status);
        throw error;
      }
      await client.query(`INSERT INTO sl_invoice_batch_items(tenant_id,batch_id,invoice_id)
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,[actor.tenantId,id,draft.id]);
    }
    return {id,label,count:drafts.length};
  });
}

export function readInvoiceBatches(pool,token,id) {
  if (id !== null && !uuid.test(id)) throw new PaymentError("Invalid batch identifier.");
  return withBrowserSession(pool,token,async(client,actor)=>{
    if (id === null) {
      const {rows}=await client.query(`SELECT b.id,b.label,b.created_at,
        (SELECT count(*)::int FROM sl_invoice_batch_items m WHERE m.tenant_id=b.tenant_id AND m.batch_id=b.id) AS invoice_count
        FROM sl_invoice_batches b WHERE b.tenant_id=$1 ORDER BY b.created_at DESC,b.id LIMIT 50`,[actor.tenantId]);
      return rows;
    }
    const {rows:[batch]}=await client.query(
      "SELECT id,label,created_at FROM sl_invoice_batches WHERE tenant_id=$1 AND id=$2",[actor.tenantId,id]);
    if (!batch) throw new PaymentError("Batch not found.",404);
    const {rows}=await client.query(`SELECT i.id,i.reference,i.order_reference,i.customer_reference,i.state,
      i.agency_lovelace::text,i.collaborator_lovelace::text,i.invoice_output,i.payment_hash,
      p.external_reference AS accounting_reference,p.recorded_at AS posted_at,
      w.state AS webhook_state,m.status AS observation,m.checked_at,
      CASE WHEN p.sequence IS NOT NULL THEN
        CASE WHEN i.state='verified' AND p.sequence=w.sequence THEN 'posted' ELSE 'review' END
      WHEN i.state='verified' THEN 'awaiting_posting' END AS accounting_state
      FROM sl_invoice_batch_items b JOIN sl_invoices i ON i.tenant_id=b.tenant_id AND i.id=b.invoice_id
      LEFT JOIN sl_financial_postings p ON p.tenant_id=i.tenant_id AND p.invoice_id=i.id
      LEFT JOIN sl_monitor_observations m ON m.tenant_id=i.tenant_id AND m.invoice_id=i.id AND m.invoice_version=i.version
      LEFT JOIN LATERAL (SELECT sequence,state FROM sl_webhook_outbox
        WHERE tenant_id=i.tenant_id AND invoice_id=i.id ORDER BY sequence DESC LIMIT 1) w ON true
      WHERE b.tenant_id=$1 AND b.batch_id=$2 ORDER BY i.order_reference,i.id`,[actor.tenantId,id]);
    return {...batch,asOf:new Date().toISOString(),rows};
  });
}

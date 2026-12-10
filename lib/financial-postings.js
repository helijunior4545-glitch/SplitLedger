import { withLedgerAccess } from "./ledger-auth.js";
import { PaymentError } from "./organization-payments.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export async function acknowledgePosting(pool, authorization, input) {
  const { invoiceId, sequence, evidenceDigest } = input ?? {};
  const externalReference = typeof input?.externalReference === "string" ? input.externalReference.trim() : "";
  if (typeof invoiceId !== "string" || !uuid.test(invoiceId) ||
      typeof sequence !== "string" || !/^[1-9]\d{0,18}$/.test(sequence) || BigInt(sequence) > 9223372036854775807n ||
      typeof evidenceDigest !== "string" || !/^[a-f0-9]{64}$/.test(evidenceDigest) ||
      !externalReference || externalReference.length > 120 || /[\x00-\x1f\x7f]/.test(externalReference)) {
    throw new PaymentError("Provide the invoice, confirmation sequence, evidence digest and accounting reference.");
  }
  return withLedgerAccess(pool, authorization, ["owner", "operator"], async (client, actor) => {
    const args = [actor.tenantId, invoiceId];
    const {rows: [invoice]} = await client.query(
      "SELECT state FROM sl_invoices WHERE tenant_id=$1 AND id=$2 FOR UPDATE", args,
    );
    if (!invoice) throw new PaymentError("Invoice not found.", 404);
    const {rows: [confirmation]} = await client.query(`
      SELECT e.sequence::text, e.evidence->>'evidenceDigest' AS digest
      FROM sl_payment_events e JOIN sl_webhook_outbox w USING (tenant_id,invoice_id,sequence)
      WHERE e.tenant_id=$1 AND e.invoice_id=$2 AND e.kind='confirmation_reached'
      ORDER BY e.sequence DESC LIMIT 1
    `, args);
    if (invoice.state !== "verified" || confirmation?.sequence !== sequence || confirmation.digest !== evidenceDigest) {
      throw new PaymentError("The referenced confirmation is no longer current. Review the invoice audit.", 409);
    }
    const projection = `sequence::text, external_reference AS "externalReference", recorded_at AS "recordedAt"`;
    const {rows: [existing]} = await client.query(
      `SELECT ${projection} FROM sl_financial_postings WHERE tenant_id=$1 AND invoice_id=$2`, args,
    );
    if (existing) {
      if (existing.sequence === sequence && existing.externalReference === externalReference) return existing;
      throw new PaymentError("The invoice already has an accounting posting. Review the audit before making adjustments.", 409);
    }
    const {rows: [created]} = await client.query(`
      INSERT INTO sl_financial_postings (tenant_id,invoice_id,sequence,external_reference,subject)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING ${projection}
    `, [...args, sequence, externalReference, actor.subject]);
    if (!created) throw new PaymentError("The accounting reference is already in use.", 409);
    return created;
  });
}

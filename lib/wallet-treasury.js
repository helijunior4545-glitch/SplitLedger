import { withBrowserSession } from "./enterprise-identity.js";
import { PaymentError, toPaymentAddress } from "./organization-payments.js";
import { ReceiptError } from "./receipt.js";

export async function readWalletTreasury(pool, token, id, getReader, access = withBrowserSession) {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) {
    throw new PaymentError("Invalid wallet identifier.");
  }
  const snapshot = await access(pool, token, async (client, actor) => {
    const binding = await client.query(
      "SELECT address_hex FROM sl_verified_wallets WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL",
      [actor.tenantId, id],
    );
    if (!binding.rowCount) throw new PaymentError("Active wallet binding not found.", 404);
    const address = toPaymentAddress(binding.rows[0].address_hex);
    const result = await client.query(`
      WITH payouts AS (
        SELECT id, reference, state, invoice_output, payment_hash,
          (CASE WHEN agency_address=$2 THEN agency_lovelace::numeric ELSE 0 END
           + CASE WHEN collaborator_address=$2 THEN collaborator_lovelace::numeric ELSE 0 END) AS lovelace
        FROM sl_invoices
        WHERE tenant_id=$1 AND network='preprod'
          AND (agency_address=$2 OR collaborator_address=$2)
          AND state IN ('verified','issued','confirming')
      ), latest AS (
        SELECT p.*, p.lovelace::text AS amount, e.created_at AS verified_at
        FROM payouts p JOIN sl_payment_events e ON e.tenant_id=$1 AND e.invoice_id=p.id
          AND e.kind='confirmation_reached'
        WHERE p.state='verified'
          AND e.sequence=(SELECT max(sequence) FROM sl_payment_events
            WHERE tenant_id=$1 AND invoice_id=p.id AND kind='confirmation_reached')
        ORDER BY verified_at DESC,p.id DESC LIMIT 10
      )
      SELECT now() AS "ledgerAsOf",
        coalesce(sum(lovelace) FILTER (WHERE state='verified'),0)::text AS "verifiedLovelace",
        coalesce(sum(lovelace) FILTER (WHERE state IN ('issued','confirming')),0)::text AS "pendingLovelace",
        count(*) FILTER (WHERE state='verified')::text AS "verifiedCount",
        coalesce((SELECT jsonb_agg(jsonb_build_object('reference',reference,'invoiceOutput',invoice_output,
          'paymentHash',payment_hash,'lovelace',amount,'verifiedAt',verified_at)
          ORDER BY verified_at DESC,id DESC) FROM latest),'[]'::jsonb) AS receipts
      FROM payouts
    `, [actor.tenantId, address]);
    return { address, ...result.rows[0] };
  });

  // The provider read runs after the database session releases its connection.
  let balance = { state: "unavailable" };
  try {
    const chain = getReader();
    const observed = await chain.get("/addresses/" + encodeURIComponent(snapshot.address));
    const amount = observed?.amount?.find?.(entry => entry?.unit === "lovelace")?.quantity;
    if (typeof amount === "string" && /^\d+$/.test(amount)) {
      balance = { state: "observed", lovelace: amount, asOf: new Date().toISOString() };
    }
  } catch (error) {
    if (error instanceof ReceiptError && error.status === 404) balance = { state: "unseen" };
  }
  return { ...snapshot, balance };
}

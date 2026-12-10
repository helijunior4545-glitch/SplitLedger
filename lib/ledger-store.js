import { randomUUID } from "node:crypto";
import { withLedgerAccess } from "./ledger-auth.js";
const max = 45000000000000000n;
export function validateDraft(input) {
  if (!input || typeof input.reference !== "string" || !input.reference.trim() ||
      input.reference.trim().length > 80) throw new Error("Invalid invoice reference");
  const amount = value => {
    if (typeof value !== "string" || !/^[1-9][0-9]{0,16}$/.test(value)) throw new Error("Invalid lovelace amount");
    const n = BigInt(value);
    if (String(n) !== value || n > max) throw new Error("Lovelace amount exceeds maximum");
    return n;
  };
  const agency = amount(input.agencyLovelace), collaborator = amount(input.collaboratorLovelace);
  if (agency + collaborator > max) throw new Error("Combined amount exceeds maximum");
  return { reference:input.reference.trim(), agencyLovelace:String(agency), collaboratorLovelace:String(collaborator) };
}
const projection = "id, reference, network, state, agency_lovelace::text, collaborator_lovelace::text, invoice_output, payment_hash, version::text, created_at, updated_at";
export async function createLedgerDraft(pool, header, input) {
  return withLedgerAccess(pool,header,["owner","operator"],async (client,actor) => {
    const draft = validateDraft(input);
    const result = await client.query(
      "INSERT INTO sl_invoices (tenant_id,id,network,reference,agency_lovelace,collaborator_lovelace) VALUES ($1,$2,'preprod',$3,$4,$5) RETURNING " + projection,
      [actor.tenantId,randomUUID(),draft.reference,draft.agencyLovelace,draft.collaboratorLovelace]);
    return result.rows[0];
  });
}
export async function listLedgerInvoices(pool, header, limit=50) {
  if (!Number.isSafeInteger(limit) || limit<1 || limit>100) throw new Error("Invalid page limit");
  return withLedgerAccess(pool,header,["owner","operator","viewer"],async (client,actor) => {
    const result = await client.query("SELECT " + projection + " FROM sl_invoices WHERE tenant_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2",[actor.tenantId,limit]);
    return result.rows;
  });
}

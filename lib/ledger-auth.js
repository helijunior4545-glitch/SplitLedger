import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const tokenPattern = new RegExp("^slp_(" + uuid + ")\\.(" + uuid + ")\\.([A-Za-z0-9_-]{43})$");
const digest = secret => createHash("sha256").update(secret).digest();
export class AccessDenied extends Error {
  constructor() { super("Invalid or unauthorized ledger credential"); this.status = 401; }
}
export function createLedgerCredential(tenantId) {
  const id = randomUUID(), secret = randomBytes(32).toString("base64url");
  const token = "slp_" + tenantId + "." + id + "." + secret;
  if (!tokenPattern.test(token)) throw new Error("Invalid tenant identifier");
  return { id, token, secretDigest: digest(secret) };
}
export function parseLedgerAuthorization(header) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) throw new AccessDenied();
  const match = tokenPattern.exec(header.slice(7));
  if (!match || match[0] !== header.slice(7)) throw new AccessDenied();
  return { tenantId: match[1], id: match[2], digest: digest(match[3]) };
}

// The credential's tenant is only a lookup selector; authorization is based on
// the matching secret, expiration, revocation and current membership in SQL.
export async function withLedgerAccess(pool, header, roles, operation) {
  const credential = parseLedgerAuthorization(header);
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('splitledger.tenant_id', $1, true)", [credential.tenantId]);
    const result = await client.query(
      "SELECT c.subject,c.secret_digest,m.role FROM sl_api_credentials c JOIN sl_memberships m ON m.tenant_id=c.tenant_id AND m.subject=c.subject WHERE c.tenant_id=$1 AND c.id=$2 AND c.revoked_at IS NULL AND c.expires_at>now()",
      [credential.tenantId,credential.id]);
    const row = result.rows[0];
    if (!row || !Buffer.isBuffer(row.secret_digest) || row.secret_digest.length !== 32 ||
        !timingSafeEqual(credential.digest,row.secret_digest) || !roles.includes(row.role)) throw new AccessDenied();
    const value = await operation(client,{ tenantId:credential.tenantId, subject:row.subject, role:row.role });
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}

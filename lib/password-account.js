import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { AccessDenied } from "./ledger-auth.js";
import { issueBrowserSession } from "./enterprise-identity.js";

const derive = promisify(scrypt);
const dummySalt = randomBytes(16);
const passwordDigest = (password, salt) =>
  derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });

export class AccountInputError extends Error {}

function parseAccount(body) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = body.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 12 || password.length > 128) {
    throw new AccountInputError("Enter a valid email and a password of 12 to 128 characters.");
  }
  return { email, password };
}

async function withLoginScope(pool, email, operation) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('splitledger.login_email',$1,true)", [email]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function registerPasswordAccount(pool, body) {
  const { email, password } = parseAccount(body);
  const organization = typeof body.organization === "string" ? body.organization.trim() : "";
  if (!organization || organization.length > 160) {
    throw new AccountInputError("Enter an organization name of up to 160 characters.");
  }
  const tenantId = randomUUID();
  const ownerCredentialId = randomUUID();
  const salt = randomBytes(16);
  const digest = await passwordDigest(password, salt);
  try {
    return await withLoginScope(pool, email, async client => {
      await client.query("SELECT set_config('splitledger.tenant_id',$1,true)", [tenantId]);
      await client.query("INSERT INTO sl_tenants(id,name) VALUES($1,$2)", [tenantId, organization]);
      await client.query("INSERT INTO sl_memberships(tenant_id,subject,role) VALUES($1,$2,'owner')", [tenantId, "owner"]);
      // This record anchors browser sessions. Its random digest has no issued API key.
      await client.query("INSERT INTO sl_api_credentials(tenant_id,id,subject,secret_digest,expires_at) VALUES($1,$2,'owner',$3,'infinity')",
        [tenantId, ownerCredentialId, randomBytes(32)]);
      await client.query("INSERT INTO sl_password_accounts(email,tenant_id,credential_id,salt,password_digest) VALUES($1,$2,$3,$4,$5)",
        [email, tenantId, ownerCredentialId, salt, digest]);
      return issueBrowserSession(client, tenantId, ownerCredentialId);
    });
  } catch (error) {
    if (error.code === "23505" && error.constraint === "sl_password_accounts_pkey") {
      throw new AccountInputError("Could not create an account with this email. If you already registered, sign in.");
    }
    throw error;
  }
}

export async function loginPasswordAccount(pool, body) {
  let input;
  try { input = parseAccount(body); } catch { throw new AccessDenied(); }
  return withLoginScope(pool, input.email, async client => {
    const { rows: [account] } = await client.query(
      "SELECT tenant_id,credential_id,salt,password_digest FROM sl_password_accounts WHERE email=$1",
      [input.email]
    );
    const digest = await passwordDigest(input.password, account?.salt ?? dummySalt);
    if (!account || !timingSafeEqual(digest, account.password_digest)) throw new AccessDenied();
    await client.query("SELECT set_config('splitledger.tenant_id',$1,true)", [account.tenant_id]);
    return issueBrowserSession(client, account.tenant_id, account.credential_id);
  });
}

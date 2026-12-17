import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { WorkflowError, createWorkflow } from "../domain/workflow.ts";
import { isStellarAddress, verifySep53 } from "../domain/wallet.ts";
import type {
  WorkflowInputs,
  WorkspaceSnapshot,
} from "../domain/workflow-types.ts";

type Role = "owner" | "requester" | "reviewer" | "viewer";
type MemberRole = Exclude<Role, "owner">;
type Account = { id: string; wallet: string };
type Member = Account & { role: Role };
const db = "splitledger_stellar.";
const migration = await readFile(
  new URL("../../db/002-iam.sql", import.meta.url),
  "utf8",
);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (prefix: string) => prefix + randomBytes(32).toString("hex");
function fail(status: number, message: string): never {
  throw new WorkflowError(status, message);
}
const ttl = 30 * 24 * 60 * 60 * 1000;
export async function createIam({
  pool,
  origin,
  now = Date.now,
}: {
  pool: Pool;
  origin: string;
  now?: () => number;
}) {
  async function tx<T>(op: (c: PoolClient) => Promise<T>): Promise<T> {
    let c: PoolClient | undefined;
    try {
      c = await pool.connect();
      await c.query("BEGIN");
      const result = await op(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      if (c) {
        try {
          await c.query("ROLLBACK");
        } catch {
          c.release(true);
          c = undefined;
        }
      }
      if (e instanceof WorkflowError) throw e;
      return fail(503, "Organization storage unavailable.");
    } finally {
      c?.release();
    }
  }
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(1785191201)");
    await c.query("SELECT pg_advisory_xact_lock(1785191220)");
    await c.query(migration);
    const v = await c.query("SELECT version FROM " + db + "iam_schema_version");
    if (v.rows.length !== 1 || v.rows[0].version !== 1)
      throw Error("Unsupported IAM schema.");
  });
  async function audit(
    c: PoolClient,
    org: string,
    actor: string,
    action: string,
    target: string | null = null,
    workspaceId: string | null = null,
  ) {
    await c.query(
      "INSERT INTO " +
        db +
        "iam_audit(organization_id,actor_id,action,target_id,workspace_id) VALUES($1,$2,$3,$4,$5)",
      [org, actor, action, target, workspaceId],
    );
  }
  async function session(c: PoolClient, access: string): Promise<Account> {
    if (!/^sls_[a-f0-9]{64}$/.test(access))
      fail(401, "Organization session required.");
    const q = await c.query<Account>(
      "SELECT a.id,a.wallet FROM " +
        db +
        "iam_sessions s JOIN " +
        db +
        "iam_accounts a ON a.id=s.account_id WHERE s.token_hash=$1 AND s.expires_at>$2 AND s.audience=$3 FOR SHARE OF s",
      [hash(access), new Date(now()), origin],
    );
    if (q.rows.length !== 1)
      fail(401, "Invalid or expired organization session.");
    return q.rows[0];
  }
  async function member(
    c: PoolClient,
    access: string,
    org: string,
    roles?: Role[],
  ): Promise<Member> {
    const a = await session(c, access);
    const q = await c.query<{ role: Role }>(
      "SELECT role FROM " +
        db +
        "iam_memberships WHERE organization_id=$1 AND account_id=$2 AND active FOR SHARE",
      [org, a.id],
    );
    if (q.rows.length !== 1) fail(404, "Organization not found.");
    const role = q.rows[0].role;
    if (roles && !roles.includes(role))
      fail(403, "Organization action forbidden.");
    return { ...a, role };
  }
  function loginMessage(
    address: string,
    challengeId: string,
    expiresAt: string,
  ) {
    return [
      "SplitLedger organization sign-in",
      "Audience: " + origin,
      "Address: " + address,
      "Challenge: " + challengeId,
      "Expires: " + expiresAt,
      "Login only; no transaction or payment authorization.",
    ].join("\n");
  }
  async function challenge(address: string) {
    if (!isStellarAddress(address)) fail(400, "Invalid Stellar account.");
    return tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(1785191221)");
      await c.query(
        "DELETE FROM " + db + "iam_challenges WHERE expires_at<=$1",
        [new Date(now())],
      );
      const counts = await c.query<{ total: number; wallet: number }>(
        "SELECT count(*)::int AS total,count(*) FILTER(WHERE wallet=$1)::int AS wallet FROM " +
          db +
          "iam_challenges",
        [address],
      );
      if (counts.rows[0].total >= 1024 || counts.rows[0].wallet >= 5)
        fail(429, "Too many sign-in challenges.");
      const challengeId = randomUUID(),
        expiresAt = new Date(now() + 300000).toISOString();
      const message = loginMessage(address, challengeId, expiresAt);
      await c.query(
        "INSERT INTO " +
          db +
          "iam_challenges(id,wallet,message,expires_at) VALUES($1,$2,$3,$4)",
        [challengeId, address, message, expiresAt],
      );
      return { challengeId, address, message, expiresAt };
    });
  }
  async function login(challengeId: string, signature: string) {
    return tx(async (c) => {
      const q = await c.query<{
        wallet: string;
        message: string;
        expires_at: Date;
      }>(
        "SELECT wallet,message,expires_at FROM " +
          db +
          "iam_challenges WHERE id=$1 FOR UPDATE",
        [challengeId],
      );
      const row = q.rows[0];
      if (
        !row ||
        row.expires_at.getTime() <= now() ||
        row.message !==
          loginMessage(row.wallet, challengeId, row.expires_at.toISOString()) ||
        !verifySep53(row.wallet, row.message, signature)
      )
        fail(401, "Invalid or expired sign-in proof.");
      await c.query("DELETE FROM " + db + "iam_challenges WHERE id=$1", [
        challengeId,
      ]);
      // Serialize account/session quotas across replicas.
      await c.query("SELECT pg_advisory_xact_lock(1785191222)");
      const existing = await c.query<Account>(
        "SELECT id,wallet FROM " + db + "iam_accounts WHERE wallet=$1",
        [row.wallet],
      );
      let account = existing.rows[0];
      if (!account) {
        const count = await c.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM " + db + "iam_accounts",
        );
        if (count.rows[0].n >= 1000) fail(503, "Account capacity reached.");
        account = { id: randomUUID(), wallet: row.wallet };
        await c.query(
          "INSERT INTO " + db + "iam_accounts(id,wallet) VALUES($1,$2)",
          [account.id, account.wallet],
        );
      }
      await c.query("DELETE FROM " + db + "iam_sessions WHERE expires_at<=$1", [
        new Date(now()),
      ]);
      const n = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM " +
          db +
          "iam_sessions WHERE account_id=$1",
        [account.id],
      );
      if (n.rows[0].n >= 5)
        fail(429, "Session capacity reached; sign out of an existing session.");
      const access = token("sls_"),
        expiresAt = new Date(now() + 3600000).toISOString();
      await c.query(
        "INSERT INTO " +
          db +
          "iam_sessions(token_hash,account_id,expires_at,audience) VALUES($1,$2,$3,$4)",
        [hash(access), account.id, expiresAt, origin],
      );
      return { access, expiresAt, account };
    });
  }
  async function logout(access: string) {
    return tx(async (c) => {
      if (!/^sls_[a-f0-9]{64}$/.test(access))
        fail(401, "Organization session required.");
      await c.query(
        "DELETE FROM " +
          db +
          "iam_sessions WHERE token_hash=$1 AND audience=$2",
        [hash(access), origin],
      );
      return { revoked: true };
    });
  }
  async function me(access: string) {
    return tx(async (c) => {
      const account = await session(c, access);
      const q = await c.query(
        "SELECT o.id,o.name,m.role FROM " +
          db +
          "iam_memberships m JOIN " +
          db +
          "organizations o ON o.id=m.organization_id WHERE m.account_id=$1 AND m.active ORDER BY o.id",
        [account.id],
      );
      return { account, organizations: q.rows };
    });
  }
  async function createOrganization(access: string, name: string) {
    return tx(async (c) => {
      const a = await session(c, access);
      await c.query("SELECT pg_advisory_xact_lock(1785191223)");
      const n = await c.query<{ total: number; owned: number }>(
        "SELECT count(*)::int AS total,count(*) FILTER(WHERE account_id=$1)::int AS owned FROM " +
          db +
          "iam_memberships WHERE role='owner'",
        [a.id],
      );
      if (n.rows[0].total >= 128 || n.rows[0].owned >= 5)
        fail(503, "Organization capacity reached.");
      const id = randomUUID();
      await c.query(
        "INSERT INTO " + db + "organizations(id,name) VALUES($1,$2)",
        [id, name],
      );
      await c.query(
        "INSERT INTO " +
          db +
          "iam_memberships(organization_id,account_id,role) VALUES($1,$2,'owner')",
        [id, a.id],
      );
      await audit(c, id, a.id, "organization_created", id);
      return { id, name, role: "owner" };
    });
  }
  async function invite(
    access: string,
    org: string,
    wallet: string,
    role: MemberRole,
  ) {
    if (
      !isStellarAddress(wallet) ||
      !["requester", "reviewer", "viewer"].includes(role)
    )
      fail(400, "Invalid invitation.");
    return tx(async (c) => {
      const a = await member(c, access, org, ["owner"]);
      await c.query(
        "SELECT id FROM " + db + "organizations WHERE id=$1 FOR UPDATE",
        [org],
      );
      const n = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM " +
          db +
          "iam_invites WHERE organization_id=$1",
        [org],
      );
      if (n.rows[0].n >= 100) fail(503, "Invitation capacity reached.");
      const existing = await c.query(
        "SELECT 1 FROM " +
          db +
          "iam_memberships m JOIN " +
          db +
          "iam_accounts a ON a.id=m.account_id WHERE m.organization_id=$1 AND a.wallet=$2",
        [org, wallet],
      );
      if (existing.rowCount)
        fail(409, "Wallet already has a membership record.");
      const code = token("sli_"),
        expiresAt = new Date(now() + 86400000).toISOString();
      await c.query(
        "INSERT INTO " +
          db +
          "iam_invites(token_hash,organization_id,wallet,role,expires_at) VALUES($1,$2,$3,$4,$5)",
        [hash(code), org, wallet, role, expiresAt],
      );
      await audit(c, org, a.id, "invitation_created");
      return { code, expiresAt, wallet, role };
    });
  }
  async function accept(access: string, code: string) {
    return tx(async (c) => {
      const a = await session(c, access);
      const q = await c.query<{
        organization_id: string;
        wallet: string;
        role: MemberRole;
        expires_at: Date;
        used_at: Date | null;
      }>(
        "SELECT organization_id,wallet,role,expires_at,used_at FROM " +
          db +
          "iam_invites WHERE token_hash=$1 FOR UPDATE",
        [hash(code)],
      );
      const i = q.rows[0];
      if (
        !i ||
        i.wallet !== a.wallet ||
        i.used_at ||
        i.expires_at.getTime() <= now()
      )
        fail(404, "Invitation not found or expired.");
      await c.query(
        "SELECT id FROM " + db + "organizations WHERE id=$1 FOR UPDATE",
        [i.organization_id],
      );
      const result = await c.query(
        "INSERT INTO " +
          db +
          "iam_memberships(organization_id,account_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [i.organization_id, a.id, i.role],
      );
      if (result.rowCount !== 1) fail(409, "Membership already exists.");
      await c.query(
        "UPDATE " +
          db +
          "iam_invites SET used_at=clock_timestamp() WHERE token_hash=$1",
        [hash(code)],
      );
      await audit(c, i.organization_id, a.id, "invitation_accepted", a.id);
      return { organizationId: i.organization_id, role: i.role };
    });
  }
  async function revoke(access: string, org: string, accountId: string) {
    return tx(async (c) => {
      const a = await member(c, access, org, ["owner"]);
      const q = await c.query(
        "UPDATE " +
          db +
          "iam_memberships SET active=false WHERE organization_id=$1 AND account_id=$2 AND active AND role<>'owner'",
        [org, accountId],
      );
      if (q.rowCount !== 1) fail(404, "Revocable member not found.");
      await audit(c, org, a.id, "member_revoked", accountId);
      return { revoked: true };
    });
  }
  async function members(access: string, org: string) {
    return tx(async (c) => {
      await member(c, access, org, ["owner"]);
      const q = await c.query(
        "SELECT a.id,a.wallet,m.role,m.active FROM " +
          db +
          "iam_memberships m JOIN " +
          db +
          "iam_accounts a ON a.id=m.account_id WHERE organization_id=$1 ORDER BY a.id",
        [org],
      );
      return q.rows;
    });
  }
  async function createWorkspace(access: string, org: string) {
    return tx(async (c) => {
      const a = await member(c, access, org, ["owner"]);
      await c.query(
        "SELECT id FROM " + db + "organizations WHERE id=$1 FOR UPDATE",
        [org],
      );
      const n = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM " +
          db +
          "organization_workspaces WHERE organization_id=$1",
        [org],
      );
      if (n.rows[0].n >= 10) fail(503, "Workspace capacity reached.");
      const engine = createWorkflow({ now, ttlMs: ttl }),
        created = engine.create({ mode: "simulation" }),
        id = created.workspace.identity.workspaceId,
        state = engine.exportWorkspace(id);
      await c.query(
        "INSERT INTO " +
          db +
          "organization_workspaces(id,organization_id,expires_at,state) VALUES($1,$2,$3,$4)",
        [id, org, new Date(state.expiresAt), JSON.stringify(state)],
      );
      await audit(c, org, a.id, "workspace_created", id);
      return {
        id,
        organizationId: org,
        mode: "simulation",
        expiresAt: created.workspace.expiresAt,
      };
    });
  }
  async function listWorkspaces(access: string, org: string) {
    return tx(async (c) => {
      await member(c, access, org);
      const q = await c.query(
        "SELECT id,expires_at,revision FROM " +
          db +
          "organization_workspaces WHERE organization_id=$1 ORDER BY created_at DESC",
        [org],
      );
      return q.rows;
    });
  }
  async function workspace(
    access: string,
    org: string,
    id: string,
    allowed: Role[] | undefined,
    op: (
      engine: ReturnType<typeof createWorkflow>,
      code: string,
    ) => WorkspaceSnapshot,
    action?: string,
    requestId?: string,
  ) {
    return tx(async (c) => {
      const a = await member(c, access, org, allowed);
      const q = await c.query<{ state: string; expires_at: Date }>(
        "SELECT state,expires_at FROM " +
          db +
          "organization_workspaces WHERE organization_id=$1 AND id=$2 FOR UPDATE",
        [org, id],
      );
      const row = q.rows[0];
      if (!row || row.expires_at.getTime() <= now())
        fail(404, "Workspace not found or expired.");
      const engine = createWorkflow({ now, ttlMs: ttl });
      engine.restoreWorkspace(JSON.parse(row.state));
      const restored = engine.exportWorkspace(id);
      if (
        restored.mode !== "simulation" ||
        restored.expiresAt !== row.expires_at.getTime()
      )
        throw Error("Workspace identity mismatch.");
      const code = engine.internalRoleAccess(
        id,
        a.role === "reviewer" ? "reviewer" : "requester",
      );
      const result = op(engine, code);
      if (action) {
        await c.query(
          "UPDATE " +
            db +
            "organization_workspaces SET state=$1,revision=revision+1 WHERE organization_id=$2 AND id=$3",
          [JSON.stringify(engine.exportWorkspace(id)), org, id],
        );
        const target = requestId ?? result.requests[0]?.id;
        if (!target) throw Error("Missing audit target.");
        await audit(c, org, a.id, action, target, id);
      }
      return {
        organizationId: org,
        memberRole: a.role,
        workspace: { ...result, identity: { workspaceId: id, role: a.role } },
      };
    });
  }
  async function auditLog(access: string, org: string) {
    return tx(async (c) => {
      await member(c, access, org, ["owner"]);
      const q = await c.query(
        "SELECT id,actor_id,action,target_id,workspace_id,created_at FROM " +
          db +
          "iam_audit WHERE organization_id=$1 ORDER BY id DESC LIMIT 100",
        [org],
      );
      return q.rows;
    });
  }
  return {
    challenge,
    login,
    logout,
    me,
    createOrganization,
    invite,
    accept,
    revoke,
    members,
    createWorkspace,
    listWorkspaces,
    auditLog,
    view: (access: string, org: string, id: string) =>
      workspace(access, org, id, undefined, (e, k) => e.view(k)),
    submit: (
      access: string,
      org: string,
      id: string,
      body: WorkflowInputs["payment"],
    ) =>
      workspace(
        access,
        org,
        id,
        ["requester"],
        (e, k) => e.submit(k, body),
        "payment_submitted",
      ),
    review: (
      access: string,
      org: string,
      id: string,
      requestId: string,
      body: WorkflowInputs["review"],
    ) =>
      workspace(
        access,
        org,
        id,
        ["reviewer"],
        (e, k) => e.review(k, requestId, body),
        "payment_reviewed",
        requestId,
      ),
  };
}
export type Iam = Awaited<ReturnType<typeof createIam>>;

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import type { Pool, PoolClient } from "pg";
import type {
  WorkflowOptions,
  WorkflowInputs,
  ChainAction,
  ChainInput,
  WorkspaceSnapshot,
  WorkspaceCreated,
  WalletChallenge,
  Role,
} from "../domain/workflow-types.ts";
import { createWorkflow, WorkflowError } from "../domain/workflow.ts";

const migration = await readFile(
  new URL("../../db/001-workspace.sql", import.meta.url),
  "utf8",
);
const hash = (x: string) => createHash("sha256").update(x).digest("hex");
const error = (status: number, message: string) =>
  new WorkflowError(status, message);
const tokenPattern = /^slw_[a-f0-9]{64}$/;
const MIGRATION_LOCK = 1785191201,
  CREATE_LOCK = 1785191202;
const DEFAULT_TTL = 30 * 24 * 60 * 60 * 1000;

export function workflowPool(connectionString: string) {
  if (
    typeof connectionString !== "string" ||
    !/^postgres(?:ql)?:\/\//.test(connectionString)
  )
    throw Error("Invalid dedicated PostgreSQL connection URL.");
  const pool = new pg.Pool({
    connectionString,
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 15000,
    statement_timeout: 15000,
    lock_timeout: 8000,
    idle_in_transaction_session_timeout: 120000,
    application_name: "splitledger-stellar",
  });
  pool.on("error", () =>
    console.error("SplitLedger workflow database idle connection failed."),
  );
  return pool;
}
type Options = WorkflowOptions & { pool: Pool; maxStoredWorkspaces?: number };
type Engine = ReturnType<typeof createWorkflow>;
type WorkspaceRow = { id: string; state: string; expires_at: Date; role: Role };
export async function createPersistentWorkflow({
  pool,
  chain = null,
  now = Date.now,
  ttlMs = DEFAULT_TTL,
  maxWorkspaces = 64,
  maxStoredWorkspaces = 256,
  maxRequests = 50,
}: Options) {
  if (!pool) throw Error("PostgreSQL pool required.");
  async function transaction<T>(
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      // Ensure the submission-attempt checkpoint reaches durable WAL before broadcast.
      await client.query("SET LOCAL synchronous_commit = on");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch {
          client.release(true);
          client = undefined;
        }
      }
      if (e instanceof WorkflowError) throw e;
      // No DB details, credentials or state in responses.
      throw error(
        503,
        "Workflow storage or operation unavailable. Refresh before retrying; never resubmit an uncertain payment.",
      );
    } finally {
      client?.release();
    }
  }
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await c.query(migration);
    const v = await c.query<{ version: number }>(
      "SELECT version FROM splitledger_stellar.schema_version",
    );
    if (v.rows.length !== 1 || v.rows[0].version !== 1)
      throw Error("Unsupported storage schema.");
  });
  function engine() {
    return createWorkflow({ chain, now, ttlMs, maxWorkspaces, maxRequests });
  }
  function decorate(result: WorkspaceSnapshot): WorkspaceSnapshot {
    return { ...result, storage: "postgresql" };
  }

  async function create(
    body: WorkflowInputs["create"],
  ): Promise<WorkspaceCreated> {
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock($1)", [CREATE_LOCK]);
      const n = await c.query<{ total: number; active: number }>(
        "SELECT count(*)::int AS total,count(*) FILTER (WHERE expires_at>$1)::int AS active FROM splitledger_stellar.workspaces",
        [new Date(now())],
      );
      if (
        n.rows[0].active >= maxWorkspaces ||
        n.rows[0].total >= maxStoredWorkspaces
      )
        throw error(
          503,
          "Workspace storage capacity reached; contact administrator.",
        );
      const e = engine(),
        result = e.create(body),
        id = result.workspace.identity.workspaceId,
        state = e.exportWorkspace(id);
      await c.query(
        "INSERT INTO splitledger_stellar.workspaces(id,expires_at,state) VALUES($1,$2,$3)",
        [id, new Date(state.expiresAt), JSON.stringify(state)],
      );
      await c.query(
        "INSERT INTO splitledger_stellar.capabilities(token_hash,workspace_id,role) VALUES($1,$3,'requester'),($2,$3,'reviewer')",
        [hash(result.requesterCode), hash(result.reviewerCode), id],
      );
      return { ...result, workspace: decorate(result.workspace) };
    });
  }
  async function run<T extends WorkspaceSnapshot | WalletChallenge>(
    access: string,
    operation: (e: Engine) => T | Promise<T>,
    { readOnly = false } = {},
  ): Promise<T> {
    if (typeof access !== "string" || !tokenPattern.test(access))
      throw error(401, "Workspace access code required.");
    return transaction(async (c) => {
      const found = await c.query<WorkspaceRow>(
        "SELECT w.id,w.state,w.expires_at,h.role FROM splitledger_stellar.capabilities h JOIN splitledger_stellar.workspaces w ON w.id=h.workspace_id WHERE h.token_hash=$1 FOR UPDATE OF w",
        [hash(access)],
      );
      if (
        found.rows.length !== 1 ||
        found.rows[0].expires_at.getTime() <= now()
      )
        throw error(401, "Invalid or expired workspace access code.");
      const row = found.rows[0],
        state: unknown = JSON.parse(row.state);
      const e = engine();
      e.restoreWorkspace(state);
      let restored;
      try {
        restored = e.exportWorkspace(row.id);
      } catch {
        throw Error("Stored identity mismatch.");
      }
      if (
        restored.id !== row.id ||
        restored.expiresAt !== row.expires_at.getTime() ||
        restored.keys[row.role === "requester" ? 0 : 1] !== hash(access)
      )
        throw Error("Stored identity mismatch.");
      const result = await operation(e);
      if (!readOnly) {
        const next = JSON.stringify(e.exportWorkspace(row.id));
        if (next !== row.state)
          await c.query(
            "UPDATE splitledger_stellar.workspaces SET state=$1,revision=revision+1,updated_at=clock_timestamp() WHERE id=$2",
            [next, row.id],
          );
      }
      return result;
    });
  }
  async function snapshotRun(
    access: string,
    operation: (e: Engine) => WorkspaceSnapshot | Promise<WorkspaceSnapshot>,
    readOnly = false,
  ) {
    return decorate(await run(access, operation, { readOnly }));
  }
  async function chainAction(
    access: string,
    id: string,
    action: ChainAction,
    body: ChainInput,
  ) {
    if (action !== "submit")
      return snapshotRun(access, (e) =>
        e.chainAction(access, id, action, body),
      );
    // Transaction 1: record the attempt + known hash. Commit must succeed before RPC.
    if (typeof body.signedXdr !== "string")
      throw error(400, "Invalid envelope.");
    const signedXdr = body.signedXdr;
    const recorded = await snapshotRun(access, (e) =>
      e.chainAction(access, id, action, body, { deferBroadcast: true }),
    );
    const r = recorded.requests.find((x) => x.id === id);
    // Transaction 2: explicit original call only; never resume or replay on restart.
    // A read/refresh/reconcile can safely recover transaction 1, including a crash here.
    if (!r) throw error(503, "Recorded submission unavailable.");
    return snapshotRun(access, (e) =>
      e.broadcastRecorded(access, id, {
        expectedVersion: r.version,
        signedXdr,
      }),
    );
  }
  return {
    create,
    view: (access: string) => snapshotRun(access, (e) => e.view(access), true),
    chainAction,
    capabilitiesInfo: () => ({
      testnetConfigured: Boolean(chain),
      storage: "postgresql",
      workspaceTtlHours: ttlMs / 3600000,
    }),
    ready: async () => {
      try {
        const r = await pool.query(
          "SELECT 1 FROM splitledger_stellar.schema_version WHERE version=1",
        );
        return r.rowCount === 1;
      } catch {
        return false;
      }
    },
    submit: (access: string, body: WorkflowInputs["payment"]) =>
      snapshotRun(access, (e) => e.submit(access, body)),
    review: (access: string, id: string, body: WorkflowInputs["review"]) =>
      snapshotRun(access, (e) => e.review(access, id, body)),
    walletChallenge: (access: string, body: { address: string }) =>
      run(access, (e) => e.walletChallenge(access, body)),
    walletVerify: (access: string, body: WorkflowInputs["signature"]) =>
      snapshotRun(access, (e) => e.walletVerify(access, body)),
    signChallenge: (
      access: string,
      id: string,
      body: WorkflowInputs["version"],
    ) => run(access, (e) => e.signChallenge(access, id, body)),
    signRequest: (access: string, id: string, body: WorkflowInputs["sign"]) =>
      snapshotRun(access, (e) => e.signRequest(access, id, body)),
  };
}

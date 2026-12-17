import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { createIam } from "./src/services/iam.ts";
import { createApp } from "./src/app.ts";
import { loadConfig } from "./src/config/env.ts";
import { createWorkflow } from "./workflow.mjs";
import { createPersistentWorkflow, workflowPool } from "./persistence.mjs";
const url = process.env.SPLITLEDGER_TEST_POSTGRES_URL;
const skip = !url ? "Requires disposable PostgreSQL" : false;
const origin = "https://splitledger.example";
const status = (n) => (e) => e.status === n;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const sign = (key, message) =>
  Buffer.from(
    key.sign(
      createHash("sha256")
        .update("Stellar Signed Message:\n")
        .update(message)
        .digest(),
    ),
  ).toString("base64");
async function login(iam, key = Keypair.random()) {
  const c = await iam.challenge(key.publicKey());
  return { ...(await iam.login(c.challengeId, sign(key, c.message))), key };
}
async function setup(t, now = Date.now) {
  const p = workflowPool(url),
    q = workflowPool(url);
  t.after(async () => {
    await Promise.all([p.end(), q.end()]);
  });
  const legacy = await createPersistentWorkflow({
    pool: p,
    maxStoredWorkspaces: 1000,
  });
  const a = await createIam({ pool: p, origin, now }),
    b = await createIam({ pool: q, origin, now });
  return { a, b, p, q, legacy };
}
test("IAM is disabled by default and requires dedicated PostgreSQL and exact HTTPS origin", async () => {
  assert.equal(loadConfig({}).SPLITLEDGER_IAM_ENABLED, false);
  assert.throws(
    () => loadConfig({ SPLITLEDGER_IAM_ENABLED: "1" }),
    /SPLITLEDGER_WORKFLOW_DATABASE_URL/,
  );
  const env = {
    SPLITLEDGER_IAM_ENABLED: "1",
    SPLITLEDGER_WORKFLOW_DATABASE_URL: "postgresql://test",
  };
  assert.throws(
    () =>
      loadConfig({ ...env, SPLITLEDGER_IAM_ORIGIN: "http://unsafe.example" }),
    /SPLITLEDGER_IAM_ORIGIN/,
  );
  assert.throws(
    () =>
      loadConfig({
        ...env,
        SPLITLEDGER_IAM_ORIGIN: "https://example.com/path",
      }),
    /SPLITLEDGER_IAM_ORIGIN/,
  );
  assert.equal(
    loadConfig({ ...env, SPLITLEDGER_IAM_ORIGIN: origin })
      .SPLITLEDGER_IAM_ENABLED,
    true,
  );
  const app = createApp(createWorkflow());
  assert.equal(
    (await (await app.request("/api/iam/status")).json()).enabled,
    false,
  );
  assert.equal((await app.request("/api/iam/me")).status, 404);
});
test(
  "wallet identity: challenge signed once across replicas, sessions hashed and independently revoked",
  { skip },
  async (t) => {
    let clock = Date.now();
    const { a, b, p } = await setup(t, () => clock),
      k = Keypair.random(),
      challenge = await a.challenge(k.publicKey());
    assert.match(challenge.message, /Audience: https:\/\/splitledger.example/);
    await assert.rejects(
      a.login(challenge.challengeId, sign(Keypair.random(), challenge.message)),
      status(401),
    );
    const signed = sign(k, challenge.message);
    const alternate = await createIam({
      pool: p,
      origin: "https://other.example",
      now: () => clock,
    });
    await assert.rejects(
      alternate.login(challenge.challengeId, signed),
      status(401),
    );
    const race = await Promise.allSettled([
      a.login(challenge.challengeId, signed),
      b.login(challenge.challengeId, signed),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    const s = race.find((r) => r.status === "fulfilled").value;
    assert.equal((await b.me(s.access)).account.wallet, k.publicKey());
    await assert.rejects(alternate.me(s.access), status(401));
    const rows = (
      await p.query(
        "SELECT token_hash FROM splitledger_stellar.iam_sessions WHERE account_id=$1",
        [s.account.id],
      )
    ).rows;
    assert.deepEqual(rows, [{ token_hash: sha(s.access) }]);
    const second = await login(b, k);
    assert.equal(second.account.id, s.account.id);
    await a.logout(s.access);
    await assert.rejects(b.me(s.access), status(401));
    assert.equal((await a.me(second.access)).account.id, s.account.id);
    clock += 3600001;
    await assert.rejects(b.me(second.access), status(401));
  },
);
test(
  "organization membership, scoped workspace, RBAC, dual roles and audit survive replicas",
  { skip },
  async (t) => {
    const { a, b, p, legacy } = await setup(t);
    const owner = await login(a),
      requester = await login(b),
      reviewer = await login(a),
      viewer = await login(b),
      stranger = await login(a);
    const org = await a.createOrganization(owner.access, "Orbit Finance"),
      other = await b.createOrganization(stranger.access, "Other");
    const invite = await a.invite(
      owner.access,
      org.id,
      requester.key.publicKey(),
      "requester",
    );
    await assert.rejects(b.accept(stranger.access, invite.code), status(404));
    const race = await Promise.allSettled([
      a.accept(requester.access, invite.code),
      b.accept(requester.access, invite.code),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    for (const [user, role] of [
      [reviewer, "reviewer"],
      [viewer, "viewer"],
    ]) {
      const i = await a.invite(
        owner.access,
        org.id,
        user.key.publicKey(),
        role,
      );
      await b.accept(user.access, i.code);
    }
    await assert.rejects(
      a.invite(requester.access, org.id, stranger.key.publicKey(), "viewer"),
      status(403),
    );
    await assert.rejects(
      a.createWorkspace(requester.access, org.id),
      status(403),
    );
    const w = await a.createWorkspace(owner.access, org.id);
    assert(!JSON.stringify(w).includes("slw_"));
    assert.equal((await b.listWorkspaces(requester.access, org.id)).length, 1);
    assert.equal((await b.listWorkspaces(stranger.access, other.id)).length, 0);
    await assert.rejects(b.view(stranger.access, org.id, w.id), status(404));
    await assert.rejects(b.view(stranger.access, other.id, w.id), status(404));
    const payment = {
      reference: "ORG-01",
      recipient: "vendor-alpha",
      asset: "DEMO_USDC",
      amount: "5000",
    };
    await assert.rejects(
      a.submit(owner.access, org.id, w.id, payment),
      status(403),
    );
    await assert.rejects(
      a.submit(viewer.access, org.id, w.id, payment),
      status(403),
    );
    const created = await b.submit(requester.access, org.id, w.id, payment),
      r = created.workspace.requests[0];
    assert.equal(r.status, "pending_review");
    await assert.rejects(
      a.review(requester.access, org.id, w.id, r.id, {
        decision: "approve",
        expectedVersion: 1,
      }),
      status(403),
    );
    const reviewed = await a.review(reviewer.access, org.id, w.id, r.id, {
      decision: "approve",
      expectedVersion: 1,
    });
    assert.equal(reviewed.workspace.requests[0].status, "ready_for_signing");
    const v = await b.view(viewer.access, org.id, w.id);
    assert.equal(v.workspace.identity.role, "viewer");
    assert.equal(v.workspace.executionEnabled, false);
    assert.equal(
      (
        await p.query(
          "SELECT 1 FROM splitledger_stellar.capabilities WHERE workspace_id=$1",
          [w.id],
        )
      ).rowCount,
      0,
    );
    const demo = await legacy.create({});
    await assert.rejects(a.view(demo.requesterCode, org.id, w.id), status(401));
    await assert.rejects(
      b.view(owner.access, org.id, demo.workspace.identity.workspaceId),
      status(404),
    );
    const audit = await a.auditLog(owner.access, org.id);
    assert(
      audit.some(
        (x) =>
          x.action === "payment_submitted" &&
          x.actor_id === requester.account.id &&
          x.target_id === r.id &&
          x.workspace_id === w.id,
      ),
    );
    assert(
      audit.some(
        (x) =>
          x.action === "payment_reviewed" &&
          x.actor_id === reviewer.account.id &&
          x.target_id === r.id,
      ),
    );
    assert(!JSON.stringify(audit).includes(invite.code));
    await a.revoke(owner.access, org.id, requester.account.id);
    await assert.rejects(b.view(requester.access, org.id, w.id), status(404));
    await assert.rejects(
      a.invite(owner.access, org.id, requester.key.publicKey(), "reviewer"),
      status(409),
    );
    await assert.rejects(
      a.revoke(owner.access, org.id, owner.account.id),
      status(404),
    );
    assert.equal(
      (await b.members(owner.access, org.id)).find(
        (x) => x.id === requester.account.id,
      ).active,
      false,
    );
  },
);
test(
  "HTTP IAM rejects capability mixing, documents distinct security and blocks nonmembers",
  { skip },
  async (t) => {
    const { a } = await setup(t);
    const user = await login(a);
    const app = createApp({ ...createWorkflow(), iam: a });
    const post = (path, body, access) =>
      app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(access ? { authorization: "Bearer " + access } : {}),
        },
        body: JSON.stringify(body),
      });
    const res = await post(
      "/api/iam/organizations",
      { name: "HTTP Org" },
      user.access,
    );
    assert.equal(res.status, 201);
    const org = await res.json();
    assert.equal(
      (
        await post(
          "/api/iam/organizations/" + org.id + "/workspaces",
          {},
          user.access,
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await app.request("/api/iam/me", {
          headers: { authorization: "Bearer slw_" + "0".repeat(64) },
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await app.request("/api/workflow", {
          headers: { authorization: "Bearer " + user.access },
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await app.request(
          "/api/iam/organizations/" + crypto.randomUUID() + "/workspaces",
          { headers: { authorization: "Bearer " + user.access } },
        )
      ).status,
      404,
    );
    const spec = await (await app.request("/openapi.json")).json();
    assert.deepEqual(spec.paths["/api/iam/me"].get.security, [
      { organizationBearer: [] },
    ]);
    assert.equal(
      spec.paths[
        "/api/iam/organizations/{org}/workspaces/{workspace}/requests/{id}/review"
      ].post.parameters.length,
      3,
    );
  },
);

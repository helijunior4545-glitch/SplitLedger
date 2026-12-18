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

test("organization pilot config is explicit and mutually exclusive with legacy execution", () => {
  const env = {
    SPLITLEDGER_IAM_ENABLED: "1",
    SPLITLEDGER_IAM_ORIGIN: origin,
    SPLITLEDGER_WORKFLOW_DATABASE_URL: "postgresql://test",
    SPLITLEDGER_IAM_TESTNET_ORGANIZATION: crypto.randomUUID(),
    SPLITLEDGER_IAM_TESTNET_GUARD: "{}",
  };
  assert.equal(
    loadConfig(env).SPLITLEDGER_IAM_TESTNET_ORGANIZATION,
    env.SPLITLEDGER_IAM_TESTNET_ORGANIZATION,
  );
  assert.throws(
    () => loadConfig({ ...env, SPLITLEDGER_IAM_ENABLED: "0" }),
    /IAM_TESTNET_GUARD/,
  );
  assert.throws(
    () => loadConfig({ ...env, SPLITLEDGER_TESTNET_GUARD: "{}" }),
    /IAM_TESTNET_GUARD/,
  );
  assert.throws(
    () =>
      loadConfig({ ...env, SPLITLEDGER_IAM_TESTNET_ORGANIZATION: undefined }),
    /IAM_TESTNET_GUARD/,
  );
});

test(
  "dedicated organization Testnet: wallet roles, dual review, durable attempt, isolation and reconciliation",
  { skip },
  async (t) => {
    const { a, p, q, legacy } = await setup(t);
    const owner = await login(a),
      treasury = await login(a),
      reviewer = await login(a),
      intruder = await login(a),
      stranger = await login(a);
    const org = await a.createOrganization(owner.access, "Dedicated Testnet"),
      other = await a.createOrganization(stranger.access, "Other Testnet");
    for (const [u, role] of [
      [treasury, "requester"],
      [reviewer, "reviewer"],
      [intruder, "requester"],
    ]) {
      const invite = await a.invite(
        owner.access,
        org.id,
        u.account.wallet,
        role,
      );
      await a.accept(u.access, invite.code);
    }
    const { Networks, Asset, StrKey } = await import("@stellar/stellar-sdk");
    const { chainConfig } = await import("./chain.mjs");
    const recipient = Keypair.random().publicKey();
    const guard = {
      contract_id: StrKey.encodeContract(
        crypto.getRandomValues(new Uint8Array(32)),
      ),
      wasm_sha256: "a".repeat(64),
      policy: {
        treasury: treasury.account.wallet,
        reviewer: reviewer.account.wallet,
        asset: Asset.native().contractId(Networks.TESTNET),
        recipients: [recipient],
        max_amount: "1000000000",
        min_reserve: "100000000",
        review_threshold: "500000000",
      },
    };
    const { policy, initialBalance } = chainConfig(guard);
    let sends = 0,
      durable = false,
      workspaceId;
    const intent = {
      reference: "b".repeat(64),
      recipient,
      asset: guard.policy.asset,
      amount: "500000000",
      nonce: "0",
      valid_until: 200,
    };
    const chain = {
      policy,
      initialBalance,
      prepare: async () => ({
        state: "reviewer_required",
        intent,
        fee: "1000",
        unsignedXdr: "mock",
        reviewerPreimage: "mock",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      approve: async (c) => ({
        ...c,
        state: "treasury_required",
        reviewerPreimage: null,
      }),
      verifyEnvelope: () => ({
        hash: "c".repeat(64),
        envelopeDigest: "d".repeat(64),
      }),
      broadcast: async () => {
        sends++;
        const state = JSON.parse(
          (
            await q.query(
              "SELECT state FROM splitledger_stellar.organization_workspaces WHERE id=$1",
              [workspaceId],
            )
          ).rows[0].state,
        );
        durable = state.requests[0][1].chain.state === "submission_unknown";
        throw Error("RPC timeout");
      },
      reconcile: async () => ({
        state: "confirmed",
        ledger: 123,
        receipt: {
          reference: intent.reference,
          recipient: intent.recipient,
          asset: intent.asset,
          amount: intent.amount,
          nonce: intent.nonce,
          treasury: treasury.account.wallet,
          reviewed: true,
          ledger: 123,
          treasury_after: "100000000",
        },
      }),
    };
    const pilot = { organizationId: org.id, chain };
    const x = await createIam({ pool: p, origin, pilot }),
      y = await createIam({ pool: q, origin, pilot });
    await assert.rejects(
      a.createWorkspace(owner.access, org.id, "testnet"),
      status(403),
    );
    await assert.rejects(
      x.createWorkspace(stranger.access, other.id, "testnet"),
      status(403),
    );
    const race = await Promise.allSettled([
      x.createWorkspace(owner.access, org.id, "testnet"),
      y.createWorkspace(owner.access, org.id, "testnet"),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    const w = race.find((r) => r.status === "fulfilled").value;
    workspaceId = w.id;
    assert.equal(w.mode, "testnet");
    assert.equal(
      (await x.listWorkspaces(owner.access, org.id))[0].mode,
      "testnet",
    );
    assert.equal(
      (await x.view(owner.access, org.id, w.id)).workspace.executionEnabled,
      true,
    );
    await assert.rejects(a.view(owner.access, org.id, w.id), status(403));
    await assert.rejects(x.view(stranger.access, other.id, w.id), status(404));
    await assert.rejects(
      x.walletChallenge(intruder.access, org.id, w.id),
      status(403),
    );
    await assert.rejects(
      x.walletChallenge(owner.access, org.id, w.id),
      status(403),
    );
    for (const u of [treasury, reviewer]) {
      const c = await x.walletChallenge(u.access, org.id, w.id);
      await assert.rejects(
        y.walletVerify(u.access, org.id, w.id, {
          challengeId: c.challengeId,
          signature: sign(intruder.key, c.message),
        }),
        status(400),
      );
      await y.walletVerify(u.access, org.id, w.id, {
        challengeId: c.challengeId,
        signature: sign(u.key, c.message),
      });
    }
    const pay = { reference: "PILOT-1", recipient, asset: "XLM", amount: "50" };
    await assert.rejects(
      x.submit(treasury.access, org.id, w.id, { ...pay, amount: "1" }),
      status(400),
    );
    await assert.rejects(
      x.submit(intruder.access, org.id, w.id, pay),
      status(403),
    );
    let r = (await x.submit(treasury.access, org.id, w.id, pay)).workspace
      .requests[0];
    assert.equal(r.status, "pending_review");
    const action = (svc, u, op, body = {}) =>
      svc.chainAction(u.access, org.id, w.id, r.id, op, {
        expectedVersion: r.version,
        ...body,
      });
    await assert.rejects(action(x, treasury, "prepare"), status(409));
    r = (
      await y.review(reviewer.access, org.id, w.id, r.id, {
        decision: "approve",
        expectedVersion: r.version,
      })
    ).workspace.requests[0];
    for (const u of [treasury, reviewer]) {
      const c = await x.signChallenge(u.access, org.id, w.id, r.id, {
        expectedVersion: r.version,
      });
      r = (
        await y.signRequest(u.access, org.id, w.id, r.id, {
          expectedVersion: r.version,
          challengeId: c.challengeId,
          signature: sign(u.key, c.message),
        })
      ).workspace.requests[0];
    }
    assert.equal(r.status, "signed_offchain");
    r = (await action(x, treasury, "prepare")).workspace.requests[0];
    r = (await action(y, reviewer, "approve", { signature: "mock" })).workspace
      .requests[0];
    const submits = await Promise.allSettled([
      action(x, treasury, "submit", { signedXdr: "mock" }),
      action(y, treasury, "submit", { signedXdr: "mock" }),
    ]);
    assert.equal(submits.filter((r) => r.status === "fulfilled").length, 1);
    r = submits.find((r) => r.status === "fulfilled").value.workspace
      .requests[0];
    assert.equal(sends, 1);
    assert.equal(durable, true);
    assert.equal(r.chain.state, "submission_unknown");
    await assert.rejects(
      action(x, treasury, "submit", { signedXdr: "mock" }),
      status(409),
    );
    const restarted = await createIam({ pool: p, origin, pilot });
    r = (await action(restarted, reviewer, "reconcile")).workspace.requests[0];
    assert.equal(r.status, "settled_testnet");
    assert.equal(sends, 1);
    assert.equal(r.chain.transactionHash, "c".repeat(64));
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
    await assert.rejects(x.view(demo.requesterCode, org.id, w.id), status(401));
    const audit = await x.auditLog(owner.access, org.id);
    assert(
      audit.some(
        (e) =>
          e.action === "testnet_submission_attempt" &&
          e.actor_id === treasury.account.id,
      ),
    );
    await x.revoke(owner.access, org.id, treasury.account.id);
    await assert.rejects(
      x.submit(treasury.access, org.id, w.id, { ...pay, reference: "PILOT-2" }),
      status(404),
    );
  },
);

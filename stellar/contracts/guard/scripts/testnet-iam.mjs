// CI only. Uses the freshly generated Testnet identities; never exports keys, tokens or envelopes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Keypair, Transaction, Networks } from "@stellar/stellar-sdk";
import { createIam } from "../../../src/services/iam.ts";
import { createChain } from "../../../chain.mjs";
import { workflowPool } from "../../../persistence.mjs";
import { createWorkflow } from "../../../workflow.mjs";
import { createApp } from "../../../src/app.ts";

const [deployment, output] = process.argv.slice(2);
const url = process.env.SPLITLEDGER_TEST_POSTGRES_URL;
if (
  process.env.STELLAR_DISPOSABLE_TESTNET !== "1" ||
  !deployment ||
  !output ||
  !url
)
  throw Error("Disposable Testnet and CI PostgreSQL only.");
const chain = createChain(JSON.parse(await readFile(deployment, "utf8")));
const key = (name) =>
  Keypair.fromSecret(
    execFileSync("stellar", ["keys", "secret", name], {
      encoding: "utf8",
      timeout: 15000,
    }).trim(),
  );
const treasury = key("treasury"),
  reviewer = key("reviewer");
assert.equal(treasury.publicKey(), chain.policy.treasury);
assert.equal(reviewer.publicKey(), chain.policy.reviewer);
const origin = "http://127.0.0.1:18080";
const messageSign = (k, m) =>
  Buffer.from(
    k.sign(
      createHash("sha256")
        .update("Stellar Signed Message:\n")
        .update(m)
        .digest(),
    ),
  ).toString("base64");
let pool = workflowPool(url),
  app;
const call = async (path, access, body) => {
  const res = await app.request("/api/iam" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(access ? { authorization: "Bearer " + access } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok)
    throw Error("IAM CI operation failed: " + path + " HTTP " + res.status);
  return res.json();
};
const login = async (k) => {
  const c = await call("/challenge", null, { address: k.publicKey() });
  return (
    await call("/login", null, {
      challengeId: c.challengeId,
      signature: messageSign(k, c.message),
    })
  ).access;
};
try {
  const initial = await createIam({ pool, origin });
  app = createApp({ ...createWorkflow(), iam: initial });
  const owner = await login(Keypair.random()),
    a = await login(treasury),
    b = await login(reviewer);
  const org = await call("/organizations", owner, {
    name: "Disposable CI Testnet pilot",
  });
  const root = "/organizations/" + org.id;
  for (const [access, k, role] of [
    [a, treasury, "requester"],
    [b, reviewer, "reviewer"],
  ]) {
    const invite = await call(root + "/invitations", owner, {
      wallet: k.publicKey(),
      role,
    });
    await call("/invitations/accept", access, { code: invite.code });
  }
  const pilot = { organizationId: org.id, chain };
  app = createApp({
    ...createWorkflow(),
    iam: await createIam({ pool, origin, pilot }),
  });
  const workspace = await call(root + "/workspaces", owner, {
    mode: "testnet",
  });
  const path = root + "/workspaces/" + workspace.id;
  for (const [access, k] of [
    [a, treasury],
    [b, reviewer],
  ]) {
    const c = await call(path + "/wallet/challenge", access, {});
    await call(path + "/wallet/verify", access, {
      challengeId: c.challengeId,
      signature: messageSign(k, c.message),
    });
  }
  const first = (result) => result.workspace.requests[0];
  let r = first(
    await call(path + "/requests", a, {
      reference: "CI-IAM-1",
      recipient: chain.policy.recipients[0],
      amount: chain.policy.reviewThreshold,
      asset: "XLM",
    }),
  );
  const req = path + "/requests/" + r.id;
  assert.equal(r.status, "pending_review");
  r = first(
    await call(req + "/review", b, {
      expectedVersion: r.version,
      decision: "approve",
    }),
  );
  for (const [access, k] of [
    [a, treasury],
    [b, reviewer],
  ]) {
    const c = await call(req + "/sign-challenge", access, {
      expectedVersion: r.version,
    });
    r = first(
      await call(req + "/sign", access, {
        expectedVersion: r.version,
        challengeId: c.challengeId,
        signature: messageSign(k, c.message),
      }),
    );
  }
  r = first(
    await call(req + "/testnet/prepare", a, { expectedVersion: r.version }),
  );
  const preimage = Buffer.from(r.chain.reviewerPreimage, "base64");
  const signature = Buffer.from(
    reviewer.sign(createHash("sha256").update(preimage).digest()),
  ).toString("base64");
  r = first(
    await call(req + "/testnet/approve", b, {
      expectedVersion: r.version,
      signature,
    }),
  );
  const tx = new Transaction(r.chain.unsignedXdr, Networks.TESTNET);
  tx.sign(treasury);
  r = first(
    await call(req + "/testnet/submit", a, {
      expectedVersion: r.version,
      signedXdr: tx.toXDR(),
    }),
  );
  const txHash = r.chain.transactionHash;
  assert.match(txHash, /^[a-f0-9]{64}$/);
  await pool.end();
  pool = workflowPool(url);
  app = createApp({
    ...createWorkflow(),
    iam: await createIam({ pool, origin, pilot }),
  });
  r = first(await call(path, a));
  assert.equal(r.chain.transactionHash, txHash);
  for (
    let i = 0;
    i < 45 && r.status !== "settled_testnet" && r.chain.state !== "failed";
    i++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    r = first(
      await call(req + "/testnet/reconcile", a, { expectedVersion: r.version }),
    );
  }
  assert.equal(r.status, "settled_testnet");
  const audit = await call(root + "/audit", owner);
  assert(
    audit.some(
      (e) => e.action === "testnet_submission_attempt" && e.target_id === r.id,
    ),
  );
  const evidence = {
    schema: "splitledger.iam-testnet.v1",
    network: "testnet",
    contract: chain.policy.contractId,
    wasmHash: chain.policy.wasmHash,
    transactionHash: txHash,
    receipt: r.chain.receipt,
    requestId: r.id,
    policyDigest: r.preview.evidenceDigest,
    proofsVerified: 2,
    storage: "postgresql",
    reopenedAfterSubmission: true,
    confirmed: true,
    organizationAuditVerified: true,
  };
  await writeFile(output, JSON.stringify(evidence, null, 2) + "\n", {
    flag: "wx",
  });
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await pool.end();
}

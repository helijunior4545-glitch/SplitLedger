<script lang="ts">
  import {
    api,
    scope,
    workspacePath,
    label,
    short,
    money,
    date,
    type Session,
    type Identity,
    type Organization,
    type Workspace,
    type Snapshot,
    type Member,
    type Audit,
    type Invite,
    type Role,
  } from "./api";
  import { onMount } from "svelte";
  let { session, onexpired }: { session: Session; onexpired: () => void } =
    $props();
  let identity = $state<Identity | null>(null),
    org = $state<Organization | null>(null),
    workspaces = $state<Workspace[]>([]),
    selected = $state(""),
    snapshot = $state<Snapshot | null>(null);
  let members = $state<Member[]>([]),
    audit = $state<Audit[]>([]),
    invite = $state<Invite | null>(null);
  let tab = $state<"operations" | "members" | "audit">("operations"),
    busy = $state(false),
    error = $state(""),
    notice = $state("");
  let orgName = $state(""),
    inviteCode = $state(""),
    wallet = $state(""),
    role = $state<Exclude<Role, "owner">>("requester");
  let reference = $state(""),
    recipient = $state("vendor-alpha"),
    amount = $state(""),
    note = $state("");
  let pending = $derived(
    snapshot?.workspace.requests.filter((r) => r.status === "pending_review")
      .length ?? 0,
  );
  let approved = $derived(
    snapshot?.workspace.requests.filter((r) =>
      ["ready_for_signing", "signed_offchain", "settled_testnet"].includes(
        r.status,
      ),
    ).length ?? 0,
  );
  async function run(op: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = "";
    notice = "";
    try {
      await op();
    } catch (e) {
      if (e && typeof e === "object" && "status" in e && e.status === 401) {
        onexpired();
        return;
      }
      error = e instanceof Error ? e.message : "Operation failed.";
    } finally {
      busy = false;
    }
  }
  async function load() {
    identity = await api<Identity>("/api/iam/me", session.access);
    if (!org && identity.organizations.length)
      await selectOrg(identity.organizations[0].id);
    else if (org && !identity.organizations.some((o) => o.id === org?.id)) {
      org = null;
      clearWorkspace();
    }
  }
  function clearWorkspace() {
    workspaces = [];
    selected = "";
    snapshot = null;
    members = [];
    audit = [];
    invite = null;
    tab = "operations";
  }
  async function selectOrg(id: string) {
    org = identity?.organizations.find((o) => o.id === id) ?? null;
    clearWorkspace();
    if (org) await loadWorkspaces();
  }
  async function loadWorkspaces() {
    if (!org) return;
    workspaces = await api<Workspace[]>(
      scope(org.id) + "/workspaces",
      session.access,
    );
    if (!selected && workspaces.length) selected = workspaces[0].id;
    await view();
  }
  async function view() {
    snapshot = null;
    if (org && selected)
      snapshot = await api<Snapshot>(
        workspacePath(org.id, selected),
        session.access,
      );
  }
  async function createOrg(e: SubmitEvent) {
    e.preventDefault();
    await run(async () => {
      const newOrg = await api<Organization>(
        "/api/iam/organizations",
        session.access,
        { name: orgName },
      );
      orgName = "";
      await load();
      await selectOrg(newOrg.id);
      notice = "Organization created.";
    });
  }
  async function accept(e: SubmitEvent) {
    e.preventDefault();
    await run(async () => {
      const accepted = await api<{ organizationId: string }>(
        "/api/iam/invitations/accept",
        session.access,
        { code: inviteCode.trim() },
      );
      inviteCode = "";
      await load();
      await selectOrg(accepted.organizationId);
      notice = "Invitation accepted.";
    });
  }
  async function createWorkspace() {
    await run(async () => {
      if (!org) return;
      const w = await api<{ id: string }>(
        scope(org.id) + "/workspaces",
        session.access,
        {},
      );
      selected = w.id;
      await loadWorkspaces();
      notice = "Simulation workspace created.";
    });
  }
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    await run(async () => {
      if (!org || !selected) return;
      snapshot = await api<Snapshot>(
        workspacePath(org.id, selected) + "/requests",
        session.access,
        { reference, recipient, amount, asset: "DEMO_USDC" },
      );
      reference = "";
      amount = "";
      notice = "Payment request saved.";
    });
  }
  async function review(
    id: string,
    version: number,
    decision: "approve" | "reject",
  ) {
    await run(async () => {
      if (!org || !selected) return;
      snapshot = await api<Snapshot>(
        workspacePath(org.id, selected) +
          "/requests/" +
          encodeURIComponent(id) +
          "/review",
        session.access,
        { expectedVersion: version, decision, note },
      );
      note = "";
      notice = "Review saved. No funds moved.";
    });
  }
  async function show(next: typeof tab) {
    await run(async () => {
      if (!org) return;
      tab = next;
      invite = null;
      if (next === "members")
        members = await api<Member[]>(
          scope(org.id) + "/members",
          session.access,
        );
      else if (next === "audit")
        audit = await api<Audit[]>(scope(org.id) + "/audit", session.access);
      else await loadWorkspaces();
    });
  }
  async function sendInvite(e: SubmitEvent) {
    e.preventDefault();
    await run(async () => {
      if (!org) return;
      invite = await api<Invite>(
        scope(org.id) + "/invitations",
        session.access,
        { wallet, role },
      );
      wallet = "";
      notice = "Invitation created. Copy the code now.";
    });
  }
  async function revoke(id: string) {
    if (!confirm("Revoke this member? This cannot be undone in this version."))
      return;
    await run(async () => {
      if (!org) return;
      await api(
        scope(org.id) + "/members/" + encodeURIComponent(id) + "/revoke",
        session.access,
        undefined,
        "POST",
      );
      members = await api<Member[]>(scope(org.id) + "/members", session.access);
      notice = "Membership revoked.";
    });
  }
  onMount(() => {
    void run(load);
  });
</script>

<div class="workspace-heading">
  <div>
    <h1>{org?.name ?? "Your organizations"}</h1>
    <p>
      {org
        ? "Manage payment controls and team access."
        : "Create an organization or accept an invitation."}
    </p>
  </div>
  <button class="secondary" onclick={() => run(load)} disabled={busy}
    >Refresh identity</button
  >
</div>
<div class="org-toolbar panel">
  <label
    >Organization<select
      value={org?.id ?? ""}
      disabled={busy}
      onchange={(e) => run(() => selectOrg(e.currentTarget.value))}
      ><option value="">Choose organization</option
      >{#each identity?.organizations ?? [] as item (item.id)}<option
          value={item.id}>{item.name} · {item.role}</option
        >{/each}</select
    ></label
  >
  <form onsubmit={createOrg}>
    <label
      >New organization<input
        bind:value={orgName}
        placeholder="Organization name"
        required
        maxlength="100"
      /></label
    ><button class="secondary" disabled={busy}>Create</button>
  </form>
  <form onsubmit={accept}>
    <label
      >Join by invitation<input
        bind:value={inviteCode}
        placeholder="sli_…"
        required
        maxlength="68"
        autocomplete="off"
      /></label
    ><button class="secondary" disabled={busy}>Accept</button>
  </form>
</div>
{#if error}<p class="notice error" role="alert">{error}</p>{/if}
{#if notice}<p class="notice success" role="status">{notice}</p>{/if}
{#if org}
  <div class="tabs" aria-label="Organization sections">
    <button
      class:active={tab === "operations"}
      disabled={busy}
      onclick={() => show("operations")}>Payment operations</button
    >{#if org.role === "owner"}<button
        class:active={tab === "members"}
        disabled={busy}
        onclick={() => show("members")}>Members</button
      ><button
        class:active={tab === "audit"}
        disabled={busy}
        onclick={() => show("audit")}>Audit log</button
      >{/if}<span class="chip neutral">{org.role}</span>
  </div>
  {#if tab === "operations"}
    <div class="panel workspace-toolbar">
      <label
        >Workspace<select
          value={selected}
          disabled={busy}
          onchange={(e) => {
            selected = e.currentTarget.value;
            void run(view);
          }}
          ><option value="">Choose workspace</option
          >{#each workspaces as w (w.id)}<option value={w.id}
              >{short(w.id)} · {w.mode} · {date(w.expires_at)}</option
            >{/each}</select
        ></label
      >
      <div class="row-actions">
        {#if org.role === "owner"}<button
            class="primary"
            disabled={busy}
            onclick={createWorkspace}>+ New workspace</button
          >{/if}<button
          class="secondary"
          disabled={busy || !selected}
          onclick={() => run(view)}>Refresh</button
        >
      </div>
    </div>
    {#if snapshot}
      <div class="metrics">
        <article>
          <p>
            {snapshot.workspace.mode === "testnet"
              ? "Available planning balance"
              : "Available simulation balance"}
          </p>
          <strong>{money(snapshot.workspace.availableBalance)}</strong><small
            >{snapshot.workspace.mode === "testnet"
              ? "XLM · not a live balance"
              : "DEMO_USDC"}</small
          >
        </article>
        <article>
          <p>Pending review</p>
          <strong>{pending}</strong><small>Requests</small>
        </article>
        <article>
          <p>Approved or signed</p>
          <strong>{approved}</strong><small
            >{snapshot.workspace.mode === "testnet"
              ? "Testnet only"
              : "No on-chain execution"}</small
          >
        </article>
      </div>
      {#if snapshot.workspace.mode === "testnet"}
        <p class="notice">
          Dedicated Testnet pilot. This dashboard is read-only for Testnet
          operations; authorized members can use the <a href="/openapi.json"
            >documented API</a
          > for signing and execution. No mainnet funds.
        </p>
      {/if}
      {#if org.role === "requester" && snapshot.workspace.mode === "simulation"}<section
          class="panel"
        >
          <div class="panel-head">
            <div>
              <h2>New payment request</h2>
              <p>Evaluate against the workspace policy.</p>
            </div>
          </div>
          <form class="payment-form" onsubmit={submit}>
            <label
              >Reference<input
                bind:value={reference}
                required
                maxlength="64"
              /></label
            ><label
              >Beneficiary<select bind:value={recipient}
                ><option value="vendor-alpha">Vendor Alpha</option><option
                  value="vendor-beta">Vendor Beta</option
                ></select
              ></label
            ><label
              >Amount (DEMO_USDC)<input
                bind:value={amount}
                required
                inputmode="decimal"
              /></label
            ><button class="primary" disabled={busy}>Submit request</button>
          </form>
        </section>{/if}
      <section class="panel">
        <div class="panel-head">
          <div>
            <h2>Payment requests</h2>
            <p>{snapshot.workspace.requests.length} recorded requests</p>
          </div>
          <span class="chip neutral"
            >{snapshot.workspace.mode === "testnet"
              ? "Testnet pilot"
              : "Simulation"}</span
          >
        </div>
        {#if org.role === "reviewer" && snapshot.workspace.mode === "simulation"}<label
            >Review note (optional)<input
              bind:value={note}
              maxlength="160"
            /></label
          >{/if}
        {#if snapshot.workspace.requests.length}<div class="table-scroll">
            <table>
              <thead
                ><tr
                  ><th>Reference / beneficiary</th><th>Amount</th><th>Status</th
                  ><th>Version</th
                  >{#if org.role === "reviewer" && snapshot.workspace.mode === "simulation"}<th
                      >Review</th
                    >{/if}</tr
                ></thead
              ><tbody
                >{#each snapshot.workspace.requests as item (item.id)}<tr
                    ><td
                      ><strong>{item.preview.intent.reference}</strong><small
                        >{item.preview.intent.recipient}</small
                      ></td
                    ><td>{money(item.preview.intent.amount)}</td><td
                      ><span
                        class="chip"
                        class:warn={item.status === "pending_review"}
                        class:bad={["blocked", "rejected"].includes(
                          item.status,
                        )}>{label(item.status)}</span
                      ></td
                    ><td>{item.version}</td
                    >{#if org.role === "reviewer" && snapshot.workspace.mode === "simulation"}<td
                        >{#if item.status === "pending_review"}<div
                            class="row-actions"
                          >
                            <button
                              class="secondary"
                              disabled={busy}
                              onclick={() =>
                                review(item.id, item.version, "approve")}
                              >Approve</button
                            ><button
                              class="danger"
                              disabled={busy}
                              onclick={() =>
                                review(item.id, item.version, "reject")}
                              >Reject</button
                            >
                          </div>{:else}—{/if}</td
                      >{/if}</tr
                  >{/each}</tbody
              >
            </table>
          </div>{:else}<div class="empty">
            <h3>No payment requests</h3>
            <p>
              {snapshot.workspace.mode === "testnet"
                ? "No Testnet payment has been recorded."
                : "A requester can create the first simulated payment."}
            </p>
          </div>{/if}
      </section>
    {:else}<section class="panel empty">
        <h2>No workspace selected</h2>
        <p>Create or select a workspace to view payment operations.</p>
      </section>{/if}
  {:else if tab === "members" && org.role === "owner"}
    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Invite a member</h2>
          <p>The invitation is bound to the recipient’s wallet.</p>
        </div>
      </div>
      <form class="payment-form" onsubmit={sendInvite}>
        <label
          >Stellar address<input
            bind:value={wallet}
            required
            maxlength="56"
            pattern={"G[A-Z2-7]{55}"}
          /></label
        ><label
          >Role<select aria-label="Role" bind:value={role}
            ><option>requester</option><option>reviewer</option><option
              >viewer</option
            ></select
          ></label
        ><button class="primary" disabled={busy}>Create invitation</button>
      </form>
      {#if invite}<div class="notice">
          <label
            >One-time invitation code<input
              readonly
              value={invite.code}
            /></label
          >
          <p>
            Expires {date(invite.expiresAt)}. Share privately with {short(
              invite.wallet,
            )}.
          </p>
          <button
            class="secondary"
            onclick={() => {
              invite = null;
            }}>Hide code</button
          >
        </div>{/if}
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Members</h2></div>
      <div class="table-scroll">
        <table>
          <thead
            ><tr><th>Wallet</th><th>Role</th><th>Status</th><th>Action</th></tr
            ></thead
          ><tbody
            >{#each members as member (member.id)}<tr
                ><td title={member.wallet}>{short(member.wallet)}</td><td
                  >{member.role}</td
                ><td>{member.active ? "Active" : "Revoked"}</td><td
                  >{#if member.role !== "owner" && member.active}<button
                      class="danger"
                      disabled={busy}
                      onclick={() => revoke(member.id)}>Revoke</button
                    >{:else}—{/if}</td
                ></tr
              >{/each}</tbody
          >
        </table>
      </div>
    </section>
  {:else if tab === "audit" && org.role === "owner"}
    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Organization audit</h2>
          <p>Latest 100 successful recorded mutations.</p>
        </div>
        <button class="secondary" disabled={busy} onclick={() => show("audit")}
          >Refresh</button
        >
      </div>
      {#if audit.length}<div class="table-scroll">
          <table>
            <thead
              ><tr
                ><th>Operation</th><th>Actor ID</th><th>Target ID</th><th
                  >Recorded</th
                ></tr
              ></thead
            ><tbody
              >{#each audit as item (item.id)}<tr
                  ><td>{label(item.action)}</td><td title={item.actor_id}
                    >{short(item.actor_id)}</td
                  ><td title={item.target_id ?? ""}
                    >{item.target_id ? short(item.target_id) : "—"}</td
                  ><td>{date(item.created_at)}</td></tr
                >{/each}</tbody
            >
          </table>
        </div>{:else}<div class="empty">No audit records.</div>{/if}
    </section>
  {/if}
{/if}

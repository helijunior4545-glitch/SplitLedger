<script lang="ts">
  import { onMount } from "svelte";
  import { api, short, type Session } from "$lib/api";
  import LoginPanel from "$lib/LoginPanel.svelte";
  import OrganizationDashboard from "$lib/OrganizationDashboard.svelte";
  import PolicySandbox from "$lib/PolicySandbox.svelte";
  import "./design.css";
  let enabled = $state(false),
    loading = $state(true),
    session = $state<Session | null>(null),
    notice = $state(""),
    busy = $state(false);
  onMount(async () => {
    try {
      const s = await api<{ enabled: boolean }>("/api/iam/status");
      enabled = s.enabled;
    } catch {
      notice = "The organization service could not be reached.";
    } finally {
      loading = false;
    }
  });
  async function onlogin(s: Session) {
    session = s;
    notice = "";
  }
  function expired() {
    session = null;
    notice = "Session expired or revoked. Sign in again.";
  }
  async function logout() {
    if (!session) return;
    busy = true;
    try {
      await api("/api/iam/logout", session.access, undefined, "POST");
      notice = "Signed out.";
    } catch {
      notice =
        "Local session cleared; remote revocation could not be confirmed.";
    } finally {
      session = null;
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>SplitLedger — Operations</title><meta
    name="description"
    content="Financial control and payment authorization on Stellar."
  /></svelte:head
>
<div class="shell">
  <aside class="sidebar">
    <a class="brand" href="/enterprise/"
      ><span class="brand-icon"><i></i><i></i></span><span
        >splitledger<span class="accent">.</span></span
      ></a
    >
    <div class="rail-label">WORKSPACE</div>
    <nav aria-label="Main navigation">
      <a class="nav current" href="/enterprise/"
        ><span aria-hidden="true">▥</span>Operations</a
      ><a class="nav" href="/#workflow"
        ><span aria-hidden="true">◇</span>Testnet lab</a
      ><a class="nav" href="/#evidence"
        ><span aria-hidden="true">≋</span>Evidence</a
      ><a class="nav" href="/openapi.json"
        ><span aria-hidden="true">⌘</span>API reference</a
      >
    </nav>
    <div class="rail-bottom">
      <div class="network">
        <span class="network-dot"></span>
        <div>Stellar environment<small>Simulation · Testnet lab</small></div>
      </div>
      <a href="/" class="nav">Legacy workspace ↗</a>
    </div>
  </aside>
  <main>
    <header class="topbar">
      <div class="breadcrumb">Workspace <span>/</span> Operations</div>
      <div class="top-actions">
        <span class="chip neutral">Simulation · Testnet</span>{#if session}<span
            class="wallet-short"
            title={session.account.wallet}>{short(session.account.wallet)}</span
          ><button class="secondary" disabled={busy} onclick={logout}
            >Sign out</button
          >{/if}
      </div>
    </header>
    <div class="content">
      {#if notice}<p class="notice" role="status">{notice}</p>{/if}
      {#if session}<OrganizationDashboard {session} onexpired={expired} />
      {:else}
        <section class="hero">
          <div class="hero-main">
            <p class="kicker">
              <span class="network-dot"></span> Stellar financial operations
            </p>
            <h1>
              Every payment.<br />Under control<span class="accent">.</span>
            </h1>
            <p>
              Set policy boundaries, separate approval responsibilities and
              preserve a verifiable record of every decision.
            </p>
            <a class="text-link" href="/#testnet"
              >View confirmed Testnet evidence ↗</a
            >
          </div>
          <div class="hero-side">
            <div class="hero-visual" aria-hidden="true">
              <div class="orbit orbit-one"></div>
              <div class="orbit orbit-two"></div>
              <div class="orbit orbit-three"></div>
              <div class="visual-core"><span></span></div>
              <div class="orbital-point p1"></div>
              <div class="orbital-point p2"></div>
            </div>
            <div class="hero-caption">
              <span>Policy</span><span>Review</span><span>Evidence</span>
            </div>
          </div>
        </section>
        <div class="entry-grid">
          <PolicySandbox /><LoginPanel {enabled} {loading} {onlogin} />
        </div>
      {/if}
      <footer>
        SplitLedger <span>Stellar · Financial execution guard</span><a
          href="/openapi.json">API documentation ↗</a
        >
      </footer>
    </div>
  </main>
</div>

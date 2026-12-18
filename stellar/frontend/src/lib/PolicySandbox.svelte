<script lang="ts">
  import { api, label, money, type Preview } from "./api";
  let reference = $state("INV-1001"),
    recipient = $state("vendor-alpha"),
    amount = $state("4200"),
    balance = $state("18000");
  let result = $state<Preview | null>(null),
    busy = $state(false),
    error = $state("");
  async function evaluate(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = "";
    result = null;
    try {
      result = await api<Preview>("/api/evaluate", undefined, {
        reference,
        recipient,
        asset: "DEMO_USDC",
        amount,
        balance,
      });
    } catch (e) {
      error = e instanceof Error ? e.message : "Evaluation failed.";
    } finally {
      busy = false;
    }
  }
</script>

<section class="panel sandbox">
  <div class="panel-head">
    <div>
      <h2>Policy sandbox</h2>
      <p>Evaluate a payment without connecting a wallet.</p>
    </div>
    <span class="chip neutral">Simulation</span>
  </div>
  <form class="form-grid" onsubmit={evaluate}>
    <label
      >Reference<input bind:value={reference} required maxlength="64" /></label
    >
    <label
      >Beneficiary<select bind:value={recipient}
        ><option value="vendor-alpha">Vendor Alpha</option><option
          value="vendor-beta">Vendor Beta</option
        ><option value="unknown-vendor">Unapproved vendor</option></select
      ></label
    >
    <label
      >Payment amount (DEMO_USDC)<input
        bind:value={amount}
        inputmode="decimal"
        required
        pattern={String.raw`[0-9]+(\.[0-9]{1,7})?`}
      /></label
    >
    <label
      >Available balance<input
        bind:value={balance}
        inputmode="decimal"
        required
        pattern={String.raw`[0-9]+(\.[0-9]{1,7})?`}
      /></label
    >
    <button class="primary full" disabled={busy}
      >{busy ? "Evaluating…" : "Evaluate policy"}</button
    >
  </form>
  {#if error}<p class="notice error" role="alert">{error}</p>{/if}
  {#if result}
    <div class="evaluation" aria-live="polite">
      <div class="panel-head">
        <span
          class="chip"
          class:bad={result.decision === "blocked"}
          class:warn={result.decision === "review_required"}
          >{label(result.decision)}</span
        ><strong
          >{money(result.remainingBalance)} <small>remaining</small></strong
        >
      </div>
      {#each result.rules as rule (rule.id)}<div class="rule">
          <span>{rule.label}</span><span
            class:positive={rule.pass}
            class:negative={!rule.pass}>{rule.pass ? "Pass" : "Check"}</span
          >
        </div>{/each}
      <p class="digest">Evidence digest <code>{result.evidenceDigest}</code></p>
    </div>
  {/if}
</section>

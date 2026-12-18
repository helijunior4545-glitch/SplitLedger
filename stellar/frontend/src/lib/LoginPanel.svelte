<script lang="ts">
  import { api, type Challenge, type Session } from "./api";
  import { connect, sign } from "./wallet";
  let {
    onlogin,
    enabled,
    loading,
  }: {
    onlogin: (session: Session) => Promise<void>;
    enabled: boolean;
    loading: boolean;
  } = $props();
  let message = $state(""),
    busy = $state(false),
    manual = $state(false),
    address = $state(""),
    signature = $state(""),
    challenge = $state<Challenge | null>(null);
  async function login() {
    busy = true;
    message = "";
    try {
      const wallet = await connect();
      const c = await api<Challenge>("/api/iam/challenge", undefined, {
        address: wallet,
      });
      const signed = await sign(wallet, c.message);
      await onlogin(
        await api<Session>("/api/iam/login", undefined, {
          challengeId: c.challengeId,
          signature: signed,
        }),
      );
    } catch (e) {
      message = e instanceof Error ? e.message : "Sign-in failed.";
    } finally {
      busy = false;
    }
  }
  async function issue(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    message = "";
    challenge = null;
    signature = "";
    try {
      challenge = await api<Challenge>("/api/iam/challenge", undefined, {
        address,
      });
    } catch (e) {
      message = e instanceof Error ? e.message : "Challenge failed.";
    } finally {
      busy = false;
    }
  }
  async function verify(e: SubmitEvent) {
    e.preventDefault();
    if (!challenge) return;
    busy = true;
    message = "";
    try {
      await onlogin(
        await api<Session>("/api/iam/login", undefined, {
          challengeId: challenge.challengeId,
          signature: signature.trim(),
        }),
      );
      signature = "";
      challenge = null;
    } catch (e) {
      message = e instanceof Error ? e.message : "Sign-in failed.";
    } finally {
      busy = false;
    }
  }
</script>

<section class="panel login">
  <div class="lock-mark" aria-hidden="true">◇</div>
  <h2>Organization access</h2>
  <p>
    Sign in with your Stellar wallet to manage organizations, members and
    payment requests.
  </p>
  {#if loading}<p role="status" class="notice">
      Checking service availability…
    </p>
  {:else if !enabled}<p class="notice">
      Organization access is not enabled on this server. The policy sandbox and
      legacy Testnet demo remain available.
    </p>
  {:else}
    <button class="primary full" onclick={login} disabled={busy}
      >{busy ? "Waiting for wallet…" : "Connect Stellar wallet"}
      <span aria-hidden="true">↗</span></button
    >
    <button
      class="subtle full"
      onclick={() => (manual = !manual)}
      disabled={busy}
      >{manual
        ? "Hide external signer"
        : "Use an external SEP-53 signer"}</button
    >
    {#if manual}
      <form onsubmit={issue}>
        <label
          >Stellar public address<input
            bind:value={address}
            required
            pattern={"G[A-Z2-7]{55}"}
            maxlength="56"
          /></label
        ><button class="secondary full" disabled={busy}
          >Generate challenge</button
        >
      </form>
      {#if challenge}<form onsubmit={verify}>
          <label
            >Sign this exact message<textarea
              readonly
              value={challenge.message}
              rows="6"
            ></textarea></label
          ><label
            >Base64 signature<input
              bind:value={signature}
              required
              maxlength="88"
              autocomplete="off"
            /></label
          ><button class="primary full" disabled={busy}
            >Verify and sign in</button
          >
        </form>{/if}
    {/if}
  {/if}
  {#if message}<p role="alert" class="notice error">{message}</p>{/if}
  <div class="login-foot">
    No seed phrase, private key or transaction required.
  </div>
  <a class="secondary full" href="/">Open existing Stellar demo ↗</a>
</section>

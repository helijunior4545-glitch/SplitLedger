export async function readJsonResponse(response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function post(path, data) {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).then(readJsonResponse);
}

export function mountWallet() {
  const select = document.querySelector("#wallet");
  const connect = document.querySelector("#connect");
  const status = document.querySelector("#wallet-status");
  const wallets = new Map();
  let active;

  function detectWallets() {
    for (const [key, provider] of Object.entries(window.cardano ?? {})) {
      if (!wallets.has(key) && typeof provider?.enable === "function") {
        wallets.set(key, provider);
        select.add(new Option(provider.name || key, key));
      }
    }
    select.disabled = connect.disabled = wallets.size === 0;
    status.textContent = wallets.size ? "Select a Cardano wallet." : "No Cardano browser wallet detected.";
  }

  detectWallets();
  window.addEventListener("load", detectWallets, { once: true });
  select.addEventListener("change", () => {
    active = undefined;
    status.textContent = "Connect the selected wallet.";
  });
  connect.addEventListener("click", async () => {
    select.disabled = connect.disabled = true;
    active = undefined;
    try {
      const wallet = await wallets.get(select.value).enable();
      if (await wallet.getNetworkId() !== 0) throw new Error("Switch the wallet to Cardano Preprod and reconnect.");
      active = wallet;
      status.textContent = "Cardano testnet wallet connected. Funding inputs will be checked on Preprod.";
    } catch (error) {
      status.textContent = error.message || "Wallet connection could not be completed.";
    } finally {
      select.disabled = connect.disabled = false;
    }
  });

  return {
    async transact(action, data, beforeSubmit) {
      const wallet = active;
      if (!wallet) throw new Error("Connect a Cardano Preprod wallet first.");
      if (await wallet.getNetworkId() !== 0) throw new Error("Switch the wallet to Preprod.");
      const [changeAddress, utxos] = await Promise.all([wallet.getChangeAddress(), wallet.getUtxos()]);
      const result = await post(`/api/${action}`, { ...data, wallet: { changeAddress, utxos } });
      if (active !== wallet || await wallet.getNetworkId() !== 0) throw new Error("The active wallet changed. Start again.");
      const witness = await wallet.signTx(result.tx, true);
      const signed = await post("/api/witness", { tx: result.tx, witness });
      if (active !== wallet || await wallet.getNetworkId() !== 0) throw new Error("The active wallet changed. Start again.");
      beforeSubmit?.(result);
      try {
        const submittedHash = await wallet.submitTx(signed.tx);
        if (submittedHash !== result.txHash) throw new Error("Unknown transaction hash.");
      } catch {
        throw new Error("Submission could not be confirmed. Check the invoice or payment status before trying again.");
      }
      return result;
    },
  };
}

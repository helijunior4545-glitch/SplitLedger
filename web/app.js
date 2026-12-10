import { createInvoice, formatAda } from "./invoice.js";

const form = document.querySelector("#invoice");
const status = document.querySelector("#invoice-status");
const outputs = ["agency", "collaborator", "total"].map(id => document.getElementById(id));

const draft = new URLSearchParams(window.location.search);
for (const name of ["agencyAmount", "collaboratorAmount"]) {
  const value = draft.get(name);
  if (value !== null && /^[1-9]\d?$/.test(value)) {
    form.elements.namedItem(name).value = value;
  }
}

function resetSummary() {
  for (const output of outputs) output.textContent = "—";
  status.textContent = "";
}

form.addEventListener("input", resetSummary);
form.addEventListener("submit", event => {
  event.preventDefault();
  resetSummary();
  try {
    const invoice = createInvoice(Object.fromEntries(new FormData(form)));
    [invoice.agencyAmount, invoice.collaboratorAmount, invoice.total].forEach((amount, index) => {
      outputs[index].textContent = `${formatAda(amount)} ADA`;
    });
    status.textContent = `Split calculated for ${invoice.reference}.`;
  } catch (error) {
    status.textContent = error.message;
  }
});

const select = document.querySelector("#wallet");
const connect = document.querySelector("#connect");
const walletStatus = document.querySelector("#wallet-status");
const wallets = new Map();

function detectWallets() {
  for (const [key, provider] of Object.entries(window.cardano ?? {})) {
    if (!wallets.has(key) && typeof provider?.enable === "function") {
      wallets.set(key, provider);
      select.add(new Option(provider.name || key, key));
    }
  }
  connect.disabled = wallets.size === 0;
  select.disabled = wallets.size === 0;
  walletStatus.textContent = wallets.size ? "Select a Cardano wallet." : "No Cardano browser wallet detected.";
}

detectWallets();
window.addEventListener("load", detectWallets, { once: true });
select.addEventListener("change", () => {
  walletStatus.textContent = "Select Connect wallet to verify the network.";
});
connect.addEventListener("click", async () => {
  connect.disabled = true;
  select.disabled = true;
  try {
    const wallet = await wallets.get(select.value).enable();
    walletStatus.textContent = (await wallet.getNetworkId()) === 0
      ? "Wallet connected on a Cardano test network."
      : "Switch the wallet to a Cardano test network and reconnect.";
  } catch {
    walletStatus.textContent = "Wallet connection could not be completed.";
  } finally {
    connect.disabled = false;
    select.disabled = false;
  }
});

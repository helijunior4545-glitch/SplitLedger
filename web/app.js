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

const receiptForm = document.querySelector("#receipt-form");
const receiptStatus = document.querySelector("#receipt-status");
const receiptResult = document.querySelector("#receipt-result");
const receiptDetails = document.querySelector("#receipt-details");
const receiptButton = receiptForm.querySelector("button");
let receiptRecord;
let receiptRequest;

receiptForm.addEventListener("input", () => {
  receiptRequest?.abort();
  receiptResult.hidden = true;
  receiptStatus.textContent = "";
});

receiptForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = new FormData(receiptForm);
  const customer = fields.get("customer").trim();
  const purpose = fields.get("purpose").trim();
  receiptResult.hidden = true;
  if (!customer || !purpose) {
    receiptStatus.textContent = "Enter both the customer and payment purpose.";
    return;
  }
  const params = new URLSearchParams({
    invoiceOutput: fields.get("invoiceOutput").trim(),
    paymentHash: fields.get("paymentHash").trim(),
  });
  receiptRequest = new AbortController();
  const { signal } = receiptRequest;
  receiptStatus.textContent = "Checking Cardano Preprod…";
  receiptButton.disabled = true;
  try {
    const response = await fetch(`/api/receipt?${params}`, { signal });
    const evidence = await response.json();
    if (!response.ok) throw new Error(evidence.error);
    if (signal.aborted) return;
    receiptRecord = { customer, purpose, evidence };
    const asAda = lovelace => `${formatAda(BigInt(lovelace))} ADA`;
    const details = [
      ["Recorded customer", customer],
      ["Payment purpose", purpose],
      ["Confirmed at", new Date(evidence.recordedAt).toLocaleString()],
      ["Confirmations reported", evidence.confirmations],
      ["Invoice output", evidence.invoiceOutput],
      ["Payment transaction", evidence.paymentHash],
      ["Agency invoice share", asAda(evidence.agency.invoicedLovelace)],
      ["Agency amount observed (includes deposit)", asAda(evidence.agency.receivedLovelace)],
      ["Collaborator invoice share", asAda(evidence.collaborator.invoicedLovelace)],
      ["Collaborator amount observed", asAda(evidence.collaborator.receivedLovelace)],
      ["Agency deposit returned", asAda(evidence.depositLovelace)],
    ];
    receiptDetails.replaceChildren(...details.map(([label, value]) => {
      const row = document.createElement("div");
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      term.textContent = label;
      description.textContent = value;
      row.append(term, description);
      return row;
    }));
    receiptStatus.textContent = "Settlement verified against Cardano Preprod.";
    receiptResult.hidden = false;
  } catch (error) {
    if (!signal.aborted) receiptStatus.textContent = error.message || "Payment verification failed.";
  } finally {
    if (receiptRequest.signal === signal) receiptButton.disabled = false;
  }
});

document.querySelector("#receipt-download").addEventListener("click", () => {
  const file = new Blob([JSON.stringify(receiptRecord, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `splitledger-${receiptRecord.evidence.paymentHash}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

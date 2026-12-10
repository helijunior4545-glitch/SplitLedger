import { formatAda } from "./invoice.js";
import { mountWallet, readJsonResponse } from "./wallet.js";

const wallet = mountWallet();
const refresh = document.querySelector("#refresh-invoice");
const terms = document.querySelector("#checkout-terms");
const pay = document.querySelector("#pay-invoice");
const invoiceStatus = document.querySelector("#checkout-status");
const paymentStatus = document.querySelector("#payment-status");
const query = new URLSearchParams({ invoiceOutput: new URLSearchParams(location.search).get("invoiceOutput") ?? "" });
let invoice;
let locked = false;

async function loadInvoice() {
  refresh.disabled = true;
  pay.disabled = true;
  invoiceStatus.textContent = "Checking Cardano Preprod…";
  try {
    invoice = await fetch(`/api/invoice?${query}`).then(readJsonResponse);
    const values = [
      ["Total", `${formatAda(BigInt(invoice.agencyAmount) + BigInt(invoice.collaboratorAmount))} ADA`],
      ["Agency", `${formatAda(BigInt(invoice.agencyAmount))} ADA`],
      ["Agency address", invoice.agencyAddress],
      ["Collaborator", `${formatAda(BigInt(invoice.collaboratorAmount))} ADA`],
      ["Collaborator address", invoice.collaboratorAddress],
    ];
    if (invoice.evidence) values.push(["Payment transaction", invoice.evidence.paymentHash], ["Evidence fingerprint (SHA-256)", invoice.evidence.evidenceDigest]);
    terms.replaceChildren(...values.map(([label, value]) => {
      const row = document.createElement("div");
      const name = document.createElement("dt");
      const text = document.createElement("dd");
      name.textContent = label;
      text.textContent = value;
      row.append(name, text);
      return row;
    }));
    terms.hidden = false;
    invoiceStatus.textContent = {
      issued: "Issued on Preprod. Awaiting payment.",
      verified: "Settlement verified on Preprod.",
      closed: "This invoice has been consumed without a verified settlement.",
    }[invoice.state];
    pay.disabled = locked || invoice.state !== "issued";
  } catch (error) {
    terms.hidden = true;
    invoiceStatus.textContent = error.message;
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", loadInvoice);
pay.addEventListener("click", async () => {
  pay.disabled = true;
  refresh.disabled = true;
  paymentStatus.textContent = "Preparing the transaction for wallet review…";
  try {
    const result = await wallet.transact("pay", { invoiceOutput: invoice.reference }, () => {
      locked = true;
    });
    paymentStatus.textContent = `Submitted on Preprod: ${result.txHash}. Refresh after confirmation.`;
  } catch (error) {
    paymentStatus.textContent = error.message;
    pay.disabled = locked;
  } finally {
    refresh.disabled = false;
  }
});
loadInvoice();

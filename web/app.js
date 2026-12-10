import { createInvoice, formatAda } from "./invoice.js";
import { LedgerConflict, mountLedger } from "./ledger.js";
import { mountWallet, readJsonResponse } from "./wallet.js";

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
    const fields = Object.fromEntries(new FormData(form));
    const invoice = createInvoice(fields);
    [invoice.agencyAmount, invoice.collaboratorAmount, invoice.total].forEach((amount, index) => {
      outputs[index].textContent = `${formatAda(amount)} ADA`;
    });
    if (event.submitter?.value === "save") {
      const customer = fields.customer.trim();
      const purpose = fields.purpose.trim();
      if (!customer || !purpose) {
        status.textContent = "Enter both the customer and payment purpose to save a draft.";
        return;
      }
      ledger.saveDraft({ ...invoice, customer, purpose });
      status.textContent = `Draft saved to Payment activity: ${invoice.reference}.`;
    } else {
      status.textContent = `Split calculated for ${invoice.reference}.`;
    }
  } catch (error) {
    status.textContent = error.message;
  }
});

const wallet = mountWallet();

const receiptForm = document.querySelector("#receipt-form");
const receiptStatus = document.querySelector("#receipt-status");
const receiptResult = document.querySelector("#receipt-result");
const receiptDetails = document.querySelector("#receipt-details");
const receiptButton = receiptForm.querySelector("button");
let receiptRecord;
let receiptRequest;

const linkedRecord = document.querySelector("#linked-record");
const linkedReference = document.querySelector("#linked-reference");
let selectedRecord;

function resetReceipt() {
  receiptRequest?.abort();
  receiptResult.hidden = true;
  receiptStatus.textContent = "";
}

function selectRecord(record) {
  resetReceipt();
  selectedRecord = record;
  linkedRecord.hidden = !record;
  linkedReference.textContent = record ? `Selected: ${record.reference}` : "";
  const { customer, purpose, invoiceOutput, paymentHash } = receiptForm.elements;
  customer.readOnly = Boolean(record);
  purpose.readOnly = Boolean(record);
  customer.value = record?.customer ?? "";
  purpose.value = record?.purpose ?? "";
  invoiceOutput.value = record?.invoiceOutput ?? record?.evidence?.invoiceOutput ?? "";
  paymentHash.value = record?.evidence?.paymentHash ?? "";
  invoiceOutput.readOnly = Boolean(record?.invoiceOutput || record?.evidence);
}

const issueForm = document.querySelector("#issue-form");
const issueStatus = document.querySelector("#issue-status");
let issuing;

const ledger = mountLedger(async record => {
  selectRecord(record);
  if (!record.invoiceOutput || record.state === "verified") {
    receiptForm.elements[record.evidence ? "paymentHash" : "invoiceOutput"].focus();
    return;
  }
  receiptStatus.textContent = "Checking the issued invoice on Preprod…";
  const params = new URLSearchParams({ invoiceOutput: record.invoiceOutput });
  try {
    const current = await fetch(`/api/invoice?${params}`).then(readJsonResponse);
    if (selectedRecord?.id !== record.id) return;
    if (record.state === "issuing" && current.state === "issued") ledger.confirmIssuance(record.id);
    if (!current.evidence) {
      receiptStatus.textContent = current.state === "closed"
        ? "The invoice is closed without a verified payment."
        : "The invoice is waiting for payment on Preprod.";
      return;
    }
    receiptForm.elements.paymentHash.value = current.evidence.paymentHash;
    receiptForm.requestSubmit();
  } catch (error) {
    if (selectedRecord?.id === record.id) receiptStatus.textContent = error.message;
  }
}, record => {
  if (issueForm.querySelector("button").disabled) return;
  issuing = record;
  issueForm.hidden = false;
  document.querySelector("#issue-reference").textContent = `Issue: ${record.reference}`;
  issueForm.elements.collaboratorAddress.value = "";
  issueForm.elements.collaboratorAddress.focus();
  issueStatus.textContent = "";
});

issueForm.addEventListener("submit", async event => {
  event.preventDefault();
  const record = issuing;
  const button = issueForm.querySelector("button");
  let stored = false;
  button.disabled = true;
  issueStatus.textContent = "Preparing the invoice for wallet review…";
  try {
    await wallet.transact("issue", {
      agencyAmount: record.agencyAmount,
      collaboratorAmount: record.collaboratorAmount,
      collaboratorAddress: issueForm.elements.collaboratorAddress.value.trim(),
    }, result => {
      ledger.recordIssuance(record.id, result.invoiceReference);
      stored = true;
    });
    issueStatus.textContent = "Invoice submitted. Share its payment link from Payment activity.";
    issueForm.hidden = true;
  } catch (error) {
    issueStatus.textContent = error.message;
    if (stored) issueForm.hidden = true;
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#clear-linked-record").addEventListener("click", () => {
  selectRecord(undefined);
  receiptForm.elements.customer.focus();
});

receiptForm.addEventListener("input", resetReceipt);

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
      ["Validator hash", evidence.validatorHash],
      ["Block hash", evidence.blockHash],
      ["Evidence fingerprint (SHA-256)", evidence.evidenceDigest],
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
    try {
      ledger.saveReceipt(receiptRecord, selectedRecord?.id);
      receiptStatus.textContent = "Settlement verified and saved to Payment activity.";
    } catch (error) {
      if (error instanceof LedgerConflict) {
        receiptRecord = undefined;
        receiptStatus.textContent = error.message;
        return;
      }
      receiptStatus.textContent = "Settlement verified. This browser could not save the receipt, but you can download it.";
    }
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

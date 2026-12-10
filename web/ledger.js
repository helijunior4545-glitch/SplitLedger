import { formatAda } from "./invoice.js";

export class LedgerConflict extends Error {}

const storageKey = "splitledger.payment-activity.v1";

function readRecords() {
  const records = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(records)) throw new Error("Invalid payment activity.");
  return records;
}

function writeRecords(records) {
  localStorage.setItem(storageKey, JSON.stringify(records));
}

const ada = amount => `${formatAda(BigInt(amount))} ADA`;

export function mountLedger(onReview, onIssue) {
  const list = document.querySelector("#ledger-records");
  const filter = document.querySelector("#ledger-filter");
  const status = document.querySelector("#ledger-status");

  function render() {
    list.replaceChildren();
    try {
      const records = readRecords().filter(record => filter.value === "all" || record.state === filter.value);
      for (const record of records) {
        const item = document.createElement("li");
        const header = document.createElement("div");
        header.className = "record-heading";
        const title = document.createElement("h3");
        title.textContent = record.reference;
        const state = document.createElement("span");
        state.className = `record-state state-${record.state}`;
        const verified = record.state === "verified";
        state.textContent = {
          verified: "Verified receipt",
          issued: "Issued · awaiting payment",
          issuing: "Issuance pending · check Preprod",
          draft: "Draft · awaiting issuance",
        }[record.state];
        header.append(title, state);

        const metadata = [
          ["Recorded customer", record.customer],
          ["Payment purpose", record.purpose],
          ["Confirmed at", verified ? new Date(record.evidence.recordedAt).toLocaleString() : "Awaiting verification"],
          ["Agency share", ada(record.agencyAmount)],
          ["Collaborator share", ada(record.collaboratorAmount)],
        ];
        if (verified) metadata.push(["Payment transaction", record.evidence.paymentHash]);
        const details = document.createElement("dl");
        for (const [label, value] of metadata) {
          const row = document.createElement("div");
          const term = document.createElement("dt");
          const description = document.createElement("dd");
          term.textContent = label;
          description.textContent = value;
          row.append(term, description);
          details.append(row);
        }

        const review = document.createElement("button");
        review.type = "button";
        review.className = "secondary-button";
        review.textContent = record.state !== "draft" ? "Recheck on Preprod" : "Reconcile draft";
        review.setAttribute("aria-label", `${review.textContent}: ${record.reference}`);
        review.addEventListener("click", () => onReview(record));

        const actions = document.createElement("div");
        actions.className = "form-actions";
        if (record.state === "draft") {
          const issue = document.createElement("button");
          issue.type = "button";
          issue.textContent = "Issue on Preprod";
          issue.addEventListener("click", () => onIssue(record));
          actions.append(issue);
        }
        if (record.invoiceOutput) {
          const checkout = document.createElement("a");
          checkout.className = "secondary-button checkout-link";
          checkout.href = `/pay?${new URLSearchParams({ invoiceOutput: record.invoiceOutput })}`;
          checkout.textContent = "Open payment link";
          actions.append(checkout);
        }
        actions.append(review);
        item.append(header, details, actions);
        list.append(item);
      }
      status.textContent = records.length ? "" : "No records match this view. Save a draft or verify a Preprod settlement to get started.";
    } catch {
      list.replaceChildren();
      status.textContent = "Payment activity could not be read from this browser.";
    }
  }

  function saveDraft({ customer, purpose, reference, agencyAmount, collaboratorAmount }) {
    const records = readRecords();
    const record = {
      id: crypto.randomUUID(), state: "draft", customer, purpose, reference,
      agencyAmount: String(agencyAmount), collaboratorAmount: String(collaboratorAmount),
    };
    writeRecords([record, ...records]);
    filter.value = "all";
    render();
  }

  function recordIssuance(id, invoiceOutput) {
    const records = readRecords();
    const record = records.find(candidate => candidate.id === id);
    if (record?.state !== "draft" || records.some(candidate => candidate.invoiceOutput === invoiceOutput)) {
      throw new LedgerConflict("This draft already has an issuance record.");
    }
    writeRecords(records.map(candidate => candidate.id === id
      ? { ...candidate, state: "issuing", invoiceOutput } : candidate));
    filter.value = "all";
    render();
  }

  function confirmIssuance(id) {
    const records = readRecords();
    writeRecords(records.map(record => record.id === id && record.state === "issuing"
      ? { ...record, state: "issued" } : record));
    render();
  }

  function saveReceipt({ customer, purpose, evidence }, linkedId) {
    const records = readRecords();
    const linked = records.find(record => record.id === linkedId);
    const existing = records.find(record =>
      (record.invoiceOutput ?? record.evidence?.invoiceOutput) === evidence.invoiceOutput);
    if (linkedId && !linked) throw new LedgerConflict("The selected record is no longer available.");
    const assignedOutput = linked?.invoiceOutput ?? linked?.evidence?.invoiceOutput;
    if ((assignedOutput && assignedOutput !== evidence.invoiceOutput) ||
        (linked && existing && linked.id !== existing.id)) {
      throw new LedgerConflict("This invoice output belongs to a different payment record.");
    }

    const agencyAmount = evidence.agency.invoicedLovelace;
    const collaboratorAmount = evidence.collaborator.invoicedLovelace;
    if (linked && (linked.agencyAmount !== agencyAmount || linked.collaboratorAmount !== collaboratorAmount)) {
      throw new LedgerConflict("The verified invoice split differs from the selected draft.");
    }
    const prior = linked ?? existing;
    const record = {
      id: prior?.id ?? crypto.randomUUID(),
      reference: prior?.reference ?? evidence.invoiceOutput,
      state: "verified", customer, purpose, agencyAmount, collaboratorAmount, evidence,
      invoiceOutput: evidence.invoiceOutput,
    };
    writeRecords([record, ...records.filter(previous => previous.id !== record.id)]);
    filter.value = "all";
    render();
  }

  filter.addEventListener("change", render);
  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) render();
  });
  render();
  return { saveDraft, recordIssuance, confirmIssuance, saveReceipt };
}

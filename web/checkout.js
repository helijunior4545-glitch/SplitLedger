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
let locked = false, busy = false;
const progress=document.querySelector('#checkout-progress'),progressMessage=document.querySelector('#checkout-progress-message');
const phaseNames=['prepare','authorize','submit','submitted'];
function paintPayment(stage,message){
 const index=phaseNames.indexOf(stage);
 progress.hidden=false;
 progress.querySelectorAll('li').forEach((li,i)=>{
  li.dataset.progress=stage==='verified'||i<index?'done':i===index?'active':'waiting';
  if(i===index)li.setAttribute("aria-current","step");else li.removeAttribute("aria-current");
 });
 progressMessage.textContent=message;
}
function interruptPayment(message){
 if(progress.hidden)return;
 for(const step of progress.querySelectorAll('li[data-progress="active"]')){step.dataset.progress='interrupted';step.removeAttribute('aria-current');}
 progressMessage.textContent=message;
}
function paintState(state){terms.parentElement.dataset.checkoutState=state;}

async function loadInvoice() {
  if(busy)return;
  busy=true;
  paintState('checking');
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
      if(label==='Agency'||label==='Collaborator')row.dataset.recipient=label.toLowerCase();
      row.append(name, text);
      return row;
    }));
    terms.hidden = false;
    paintState(invoice.state);
    if(invoice.state==='verified'&&!progress.hidden)paintPayment('verified','Invoice settlement verified against the current Preprod provider response. Recheck after a chain change.');
    else if(invoice.state!=='verified'&&!progress.hidden&&progress.querySelectorAll('[data-progress="done"]').length===4){progress.hidden=true;progressMessage.textContent='';}
    invoiceStatus.textContent = {
      issued: "Issued on Preprod. Awaiting payment.",
      verified: "Settlement verified on Preprod.",
      closed: "This invoice has been consumed without a verified settlement.",
    }[invoice.state];
    pay.disabled = locked || invoice.state !== "issued";
  } catch (error) {
    invoice=undefined;terms.hidden = true;paintState('unavailable');
    if(!progress.hidden&&progress.querySelectorAll('[data-progress="done"]').length===4){progress.hidden=true;progressMessage.textContent='';}
    else interruptPayment('Current chain observation unavailable. Refresh before taking another action.');
    invoiceStatus.textContent = error.message;
  } finally {
    busy=false;refresh.disabled = false;
  }
}

refresh.addEventListener("click", loadInvoice);
pay.addEventListener("click", async () => {
  if(busy||locked||invoice?.state!=="issued")return;
  busy=true;
  pay.disabled = true;
  refresh.disabled = true;
  paymentStatus.textContent = "Preparing the transaction for wallet review…";
  try {
    const result = await wallet.transact("pay", { invoiceOutput: invoice.reference }, () => {
      locked = true;
    }, stage=>paintPayment(stage,{prepare:'Building from the observed invoice output.',authorize:'Review both payouts and fees in your wallet.',submit:'Submitting the signed transaction.',submitted:'Wallet reported submission. Chain verification is still pending.'}[stage]));
    paymentStatus.textContent = `Submitted on Preprod: ${result.txHash}. Refresh after confirmation.`;
  } catch (error) {
    paymentStatus.textContent = error.message;
    interruptPayment(locked?'Submission uncertain. Refresh the invoice; do not create another payment.':'Authorization or preparation interrupted. Review the status before trying again.');
    pay.disabled = locked;
  } finally {
    busy=false;refresh.disabled = false;
  }
});
loadInvoice();

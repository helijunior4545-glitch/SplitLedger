import { formatAda, parseLovelace } from "./invoice.js";

const form=document.querySelector("#verify-form");
const status=document.querySelector("#verify-status");
const fields=document.querySelector("#evidence-fields");
const amounts=document.querySelector("#receipt-amounts");
const recipients=document.querySelector("#receipt-recipients");
const depositValue=document.querySelector("#receipt-deposit-value");
const agencyTotal=document.querySelector("#receipt-agency-total");
const chainDetails=document.querySelector("#receipt-chain-details");
const empty=document.querySelector("#empty-evidence");
const download=document.querySelector("#download-evidence");
const signal=document.querySelector('#verification-signal'),signalLabel=document.querySelector('#verification-signal-label'),signalDetail=document.querySelector('#verification-signal-detail');
function paintSignal(state,label,detail){signal.dataset.verification=state;signalLabel.textContent=label;signalDetail.textContent=detail;}
let evidence;
let request;
const params=new URLSearchParams(location.search);
for(const key of ["invoiceOutput","paymentHash"]) if(params.has(key)) form.elements[key].value=params.get(key);
function renderAmounts(data) {
  const asAda = amount => formatAda(amount) + " ADA";
  const deposit = parseLovelace(data.depositLovelace);
  const agencyReceived = parseLovelace(data.agency.receivedLovelace);
  const payouts = [
    { label: "Agency", role: "agency", invoiced: parseLovelace(data.agency.invoicedLovelace), received: agencyReceived - deposit },
    { label: "Collaborator", role: "collaborator", invoiced: parseLovelace(data.collaborator.invoicedLovelace), received: parseLovelace(data.collaborator.receivedLovelace) },
  ];
  if (payouts.some(({ invoiced, received }) => received < invoiced)) throw Error("Incomplete settlement evidence.");
  recipients.replaceChildren(...payouts.map(({ label, role, invoiced, received }) => {
    const card = document.createElement("div");
    card.dataset.receiptRole = role;
    const heading = document.createElement("h4");
    heading.textContent = label;
    const values = document.createElement("dl");
    const rows = [["Invoiced", invoiced], ["Observed payout", received]];
    if (received > invoiced) rows.push(["Above invoiced amount", received - invoiced]);
    for (const [name, amount] of rows) {
      const row = document.createElement("div");
      const term = document.createElement("dt");
      const value = document.createElement("dd");
      term.textContent = name;
      value.textContent = asAda(amount);
      row.append(term, value);
      values.append(row);
    }
    card.append(heading, values);
    return card;
  }));
  depositValue.textContent = asAda(deposit);
  agencyTotal.textContent = asAda(agencyReceived);
}
function reset(){
  request?.abort();request=undefined;evidence=undefined;fields.replaceChildren();recipients.replaceChildren();amounts.hidden=true;chainDetails.hidden=true;chainDetails.open=false;empty.hidden=false;download.hidden=true;fields.removeAttribute("aria-busy");
  form.querySelector("button").disabled=false;
  paintSignal('idle','Awaiting identifiers','No evidence retrieved.');
}
form.addEventListener("input",()=>{reset();status.textContent="Ready to verify the new identifiers.";});
form.addEventListener("submit",async event=>{
  event.preventDefault();reset();const controller=new AbortController();request=controller;
  form.querySelector("button").disabled=true;fields.setAttribute("aria-busy","true");paintSignal("checking","Reading Preprod","Awaiting the server verification response.");status.textContent="Checking transaction, contract, payouts and block on Preprod…";
  try{
    const query=new URLSearchParams(new FormData(form));
    const response=await fetch("/api/receipt?"+query,{signal:controller.signal,cache:"no-store"});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||"Verification unavailable.");
    if(request!==controller)return;
    if(data?.schema!=="splitledger.settlement.v1"||data.network!=="preprod"||
      !Number.isSafeInteger(data.confirmations)||data.confirmations<0||
      !/^[a-f0-9]{64}$/.test(data.evidenceDigest??""))throw Error("Incomplete settlement evidence.");
    renderAmounts(data);
    const entries=[["Network",data.network],["Invoice output",data.invoiceOutput],["Payment transaction",data.paymentHash],["Validator hash",data.validatorHash],["Block hash",data.blockHash],["Redeemer data hash",data.redeemerDataHash],["Block time",data.recordedAt],["Reported confirmations",data.confirmations],["Agency address",data.agency.address],["Agency invoiced / total observed incl. deposit (lovelace)",data.agency.invoicedLovelace+" / "+data.agency.receivedLovelace],["Collaborator address",data.collaborator.address],["Collaborator invoiced / observed (lovelace)",data.collaborator.invoicedLovelace+" / "+data.collaborator.receivedLovelace],["Deposit returned (lovelace)",data.depositLovelace],["Evidence fingerprint (SHA-256)",data.evidenceDigest]];
    fields.replaceChildren(...entries.map(([key,value])=>{const row=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=key;dd.textContent=value;
      if(key.startsWith("Agency"))row.dataset.evidenceRole="agency";
      else if(key.startsWith("Collaborator"))row.dataset.evidenceRole="collaborator";
      else if(key==="Evidence fingerprint (SHA-256)")row.dataset.evidenceRole="fingerprint";
      row.append(dt,dd);return row;}));
    evidence=data;
    empty.hidden=true;amounts.hidden=false;chainDetails.hidden=false;download.hidden=false;paintSignal("verified","Settlement verified",String(data.confirmations)+" reported confirmations · provider response");status.textContent="Settlement verified against the provider response. Recheck after a rollback.";
  }catch(error){if(request===controller){evidence=undefined;paintSignal("unavailable","Verification not completed","No verified result is available for these identifiers.");status.textContent=error.message||"Verification unavailable.";}}
  finally{if(request===controller){fields.removeAttribute("aria-busy");form.querySelector("button").disabled=false;}}
});
download.addEventListener("click",()=>{
  if(!evidence)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(evidence,null,2)],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download="splitledger-"+evidence.paymentHash+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});

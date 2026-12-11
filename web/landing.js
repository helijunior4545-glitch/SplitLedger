const share = document.querySelector("#agency-share");
const agency = document.querySelector("#example-agency");
const collaborator = document.querySelector("#example-collaborator");
const percent = document.querySelector("#agency-percent");
const draftLink = document.querySelector("#draft-link");
const panel = document.querySelector(".split-visual");
const allocation = document.querySelector(".allocation");
const agencyAmounts = document.querySelectorAll("[data-agency-amount]");
const collaboratorAmounts = document.querySelectorAll("[data-collaborator-amount]");
const status = document.querySelector("#simulation-status");
const simulate = document.querySelector("#simulate-payment");
const simulateShortfall = document.querySelector("#simulate-shortfall");
const settlementStages = [...panel.querySelectorAll(".settlement-stages li")];
const phaseButtons = settlementStages.map(stage => stage.querySelector("button"));
const settlementPhase = document.querySelector("#settlement-phase");
const phaseTitle = document.querySelector("#phase-title");
const phaseSymbol = document.querySelector("#phase-symbol");
const settlementPhases = [
  { title: "Set the invoice terms", symbol: "split", message: "Set both recipients and their required payout amounts before the client pays.", duration: 650 },
  { title: "Authorize from a wallet", symbol: "payment", message: "The payer reviews the terms and signs the settlement in their wallet.", duration: 780 },
  { title: "Enforce both payouts", symbol: "distribute", message: "The validator requires both payouts and the agency deposit refund in the same transaction.", duration: 1350 },
  { title: "Verify the settlement", symbol: "approve", message: "Check the consumed invoice, contract action and both payouts.", duration: 800 },
  { title: "Record the evidence", symbol: "receipt", message: "Retain the confirmation event and evidence fingerprint in the organization ledger when configured.", duration: 850 },
];
const readyPhase = { title: "Explore the settlement", symbol: "split", message: "Choose a stage or run the full demo." };
const completePhase = { title: "Simulation complete", symbol: "receipt", message: "The sample receipt is ready. No transaction was submitted." };
let settlementRun = 0;

function paintStages(steps, phase) {
  steps.forEach((step, index) => {
    step.dataset.progress = index < phase ? "done" : index === phase ? "active" : "waiting";
    if (index === phase) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });
}

function setSymbol(element, symbol) {
  element.className = `symbol symbol-${symbol}`;
}

function paintSettlement(phase, rejected = false) {
  const state = rejected
    ? { title: "Settlement rejected", symbol: "attention", message: "The collaborator payout is below the agreed minimum. Neither payout settles." }
    : phase < 0 ? readyPhase : settlementPhases[phase] ?? completePhase;
  panel.toggleAttribute("data-rejected", rejected);
  panel.dataset.phase = String(phase);
  panel.style.setProperty("--phase-duration",`${state.duration??650}ms`);
  paintStages(settlementStages, phase);
  phaseTitle.textContent = state.title;
  settlementPhase.textContent = state.message;
  setSymbol(phaseSymbol, state.symbol);
  replayAnimation(phaseSymbol, "symbol-response");
}

for (const [index, button] of phaseButtons.entries()) {
  button.disabled = false;
  button.addEventListener("click", () => {
    stopAutoDemo(panel);
    settlementRun++;
    cancelDelay(panel);
    replayAnimation(panel, "is-simulating");
    paintSettlement(index);
    status.textContent = `Simulation · ${settlementPhases[index].title}. No funds are sent.`;
  });
}

function updateSplit() {
  const agencyAmount = Number(share.value);
  const collaboratorAmount = 100 - agencyAmount;
  allocation.style.setProperty("--agency", String(agencyAmount));
  allocation.style.setProperty("--collaborator", String(collaboratorAmount));
  for (const amount of agencyAmounts) amount.textContent = `${agencyAmount} ADA`;
  for (const amount of collaboratorAmounts) amount.textContent = `${collaboratorAmount} ADA`;
  agency.textContent = String(agencyAmount);
  collaborator.textContent = String(collaboratorAmount);
  percent.value = `${agencyAmount}%`;
  draftLink.href = `/workspace?agencyAmount=${agencyAmount}&collaboratorAmount=${collaboratorAmount}`;
  settlementRun++;
  cancelDelay(panel);
  panel.classList.remove("is-simulating");
  paintSettlement(-1);
  status.textContent = "Simulation only. No funds are sent.";
}

share.disabled = false;
simulate.disabled = false;
simulateShortfall.disabled = false;
share.addEventListener("input", () => {
  stopAutoDemo(panel);
  updateSplit();
});
simulate.addEventListener("click", () => {
  stopAutoDemo(panel);
  void runSettlement();
});

simulateShortfall.addEventListener("click", () => {
  stopAutoDemo(panel);
  void runSettlement(true);
});

const workflowSteps = document.querySelectorAll(".workflow-step");

function replayAnimation(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function playStep(step) {
  replayAnimation(step, "is-playing");
}

const stepObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) {
      playStep(target);
      stepObserver.unobserve(target);
    }
  }
}, { threshold: 0.5 }) : null;

for (const step of workflowSteps) {
  const replay = step.querySelector(".replay");
  replay.disabled = false;
  replay.addEventListener("click", () => {
    stepObserver?.unobserve(step);
    playStep(step);
  });
  if (stepObserver) stepObserver.observe(step);
}

// A replayable explanation, never presented as a live verification result.
const demo=document.querySelector("#evidence-demo");
const demoSteps=[...demo.querySelectorAll("[data-check]")];
const demoStatus=document.querySelector("#evidence-status");
const validButton=document.querySelector("#simulate-valid"),invalidButton=document.querySelector("#simulate-invalid");
let generation=0;
// Each illustration owns at most one timer. Manual interaction cancels the old
// delay immediately; generation guards prevent obsolete runs painting a frame.
const pendingDelays=new Map();
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
function cancelDelay(owner){
 const pending=pendingDelays.get(owner);
 if(pending){clearTimeout(pending.timer);pendingDelays.delete(owner);pending.resolve();}
}
function wait(owner,ms){
 cancelDelay(owner);
 return new Promise(resolve=>{
  const timer=setTimeout(()=>{pendingDelays.delete(owner);resolve();},reducedMotion.matches?0:ms);
  pendingDelays.set(owner,{timer,resolve});
 });
}
reducedMotion.addEventListener("change",event=>{
 if(event.matches){
  for(const owner of pendingDelays.keys())cancelDelay(owner);
  for(const owner of autoDemos.keys())autoObserver?.unobserve(owner);
  autoDemos.clear();
 }
});
// One finite, interruptible choreography. No actual signing, funding or writes.
async function runSettlement(shortfall = false) {
  const run = ++settlementRun;
  cancelDelay(panel);
  replayAnimation(panel, "is-simulating");
  status.textContent = "Simulation only. No funds are sent.";
  for (const [index, phase] of settlementPhases.entries()) {
    if (run !== settlementRun) return;
    if (shortfall && index === 2) {
      paintSettlement(index, true);
      status.textContent = "Simulated rejection by the Cardano validator.";
      return;
    }
    paintSettlement(index);
    await wait(panel,phase.duration);
  }
  if (run !== settlementRun) return;
  paintSettlement(settlementPhases.length);
  status.textContent = `Simulated: ${agency.textContent} ADA to the agency and ${collaborator.textContent} ADA to the collaborator.`;
}
updateSplit();

async function runEvidenceDemo(valid){
  const run=++generation;
  cancelDelay(demo);
  const delay=720;
  for(const step of demoSteps){delete step.dataset.state;step.querySelector("[data-result]").textContent="Ready";}
  for(let index=0;index<demoSteps.length;index++){
    if(run!==generation)return;
    const step=demoSteps[index],result=step.querySelector("[data-result]");
    step.dataset.state="checking";result.textContent="Checking";
    demoStatus.textContent="Simulation: "+step.querySelector("strong").textContent;
    await wait(demo,delay);if(run!==generation)return;
    if(!valid&&index===2){
      step.dataset.state="failed";result.textContent="Rejected";
      for(const next of demoSteps.slice(index+1)){next.dataset.state="skipped";next.querySelector("[data-result]").textContent="Skipped";}
      demoStatus.textContent="Simulated rejection: collaborator payout below invoice requirement. No evidence generated.";return;
    }
    step.dataset.state="passed";result.textContent="Passed";
  }
  demoStatus.textContent="Simulated success: all checks passed. A real fingerprint is available through public verification.";
}
validButton.disabled=false;invalidButton.disabled=false;
validButton.addEventListener("click", () => {
  stopAutoDemo(demo);
  void runEvidenceDemo(true);
});
invalidButton.addEventListener("click", () => {
  stopAutoDemo(demo);
  void runEvidenceDemo(false);
});

const autoDemos = new Map([[panel, runSettlement], [demo, () => runEvidenceDemo(true)]]);
const autoObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (!isIntersecting || !autoDemos.has(target)) continue;
    const play = autoDemos.get(target);
    autoObserver.unobserve(target);
    autoDemos.delete(target);
    if (!document.hidden) {
      target.querySelector('[role="status"]').setAttribute("aria-live", "off");
      void play();
    }
  }
}, {threshold: .3}) : null;

function stopAutoDemo(element) {
  element.querySelector('[role="status"]').removeAttribute("aria-live");
  autoDemos.delete(element);
  autoObserver?.unobserve(element);
}

if (!reducedMotion.matches) {
  for (const element of autoDemos.keys()) autoObserver?.observe(element);
}

const monitorConsole=document.querySelector(".monitor-console");
const monitorBlocks=[...monitorConsole.querySelectorAll(".monitor-track i")];
const monitorDepth=document.querySelector("#monitor-depth"),monitorFinance=document.querySelector("#monitor-finance"),monitorObservation=document.querySelector("#monitor-observation"),monitorStatus=document.querySelector("#monitor-status");
const monitorSymbol = document.querySelector("#monitor-symbol");
const observationSymbols = { waiting: "split", confirming: "payment", verified: "approve", outage: "offline", review: "attention" };
// The HTML starts in the completed illustrative state. Only a button starts a run.
let monitorGeneration=0;
function paintMonitor(depth,finance,observation,label){
  monitorBlocks.forEach((block,index)=>block.classList.toggle("is-confirmed",index<depth));
  monitorDepth.textContent=depth+" / 8";monitorFinance.textContent=finance;monitorObservation.textContent=label;
  if (monitorConsole.dataset.observation !== observation) {
    setSymbol(monitorSymbol, observationSymbols[observation]);
    replayAnimation(monitorSymbol, "symbol-response");
    monitorConsole.dataset.observation = observation;
  }
}
async function playMonitor(scenario){
  const run=++monitorGeneration,delay=380;
  cancelDelay(monitorConsole);
  paintMonitor(0,"Issued","waiting","Waiting");
  monitorStatus.textContent="Simulation: invoice registered; waiting for a matching settlement.";
  await wait(monitorConsole,delay);if(run!==monitorGeneration)return;
  for(let depth=1;depth<=8;depth++){
    paintMonitor(depth,depth===8?"Verified":"Confirming",depth===8?"verified":"confirming",depth===8?"Verified":"Confirming");
    monitorStatus.textContent=depth===8?"Simulation: confirmation policy reached.":"Simulation: matching settlement observed; confirmation depth is increasing.";
    await wait(monitorConsole,delay);if(run!==monitorGeneration)return;
  }
  if(scenario==="outage"){
    paintMonitor(8,"Verified","outage","Unavailable");monitorDepth.textContent="8 / 8 · last seen";
    monitorStatus.textContent="Simulation: provider unavailable. Last verified state is retained, but current chain visibility is unknown.";
  }else if(scenario==="review"){
    paintMonitor(8,"Verified","review","Review required");monitorDepth.textContent="8 / 8 · last seen";
    monitorStatus.textContent="Simulation: changed chain evidence. Reconciliation required before the stored financial state can change.";
  }
}
for(const button of monitorConsole.querySelectorAll("[data-monitor]")){
  button.disabled=false;button.addEventListener("click",()=>playMonitor(button.dataset.monitor));
}

const integration=document.querySelector("#integration-demo"),integrationButtons=[...integration.querySelectorAll("[data-integration]")],integrationSteps=[...integration.querySelectorAll(".integration-stages li")],integrationCode=document.querySelector("#integration-code code"),integrationFields=document.querySelector("#integration-fields"),integrationStatus=document.querySelector("#integration-status"),integrationCaption=document.querySelector("#integration-caption"),integrationReplay=document.querySelector("#play-integration");
const integrationExamples={
 receipt:{method:"GET",request:" /api/receipt\n?invoiceOutput=TRANSACTION_HASH%230\n&paymentHash=PAYMENT_HASH",fields:["network","invoiceOutput","paymentHash","validatorHash","blockHash","evidenceDigest"],labels:["Request","Verify","Respond"],messages:["Receive the two public transaction identifiers.","Read and validate the invoice spend through the configured provider.","Return versioned JSON and its evidence fingerprint."],caption:"Schema: splitledger.settlement.v1 · Public chain data only."},
 webhook:{method:"POST",request:" https://receiver.example/events\nX-SplitLedger-Timestamp: <unix seconds>\nX-SplitLedger-Signature: v1=<HMAC>\nBody type: payment.confirmed",fields:["id","invoiceId","paymentHash","evidenceDigest","confirmations"],labels:["Persist","Sign","Deliver"],messages:["Store the confirmation event and outbox row atomically.","Sign the exact body and timestamp with the configured secret.","Attempt delivery; the receiver must deduplicate the stable event ID."],caption:"Schema: splitledger.webhook.v1 · Requires administrator configuration. Duplicate deliveries are possible."}
};
const integrationSymbol = document.querySelector("#integration-symbol");
const integrationSymbols = {
  receipt: ["split", "approve", "receipt"],
  webhook: ["receipt", "payment", "approve"],
};
let integrationMode="receipt",integrationRun=0;
function selectIntegration(mode){
 integrationRun++;cancelDelay(integration);integrationMode=mode;
 const item=integrationExamples[mode],verb=document.createElement("span");verb.textContent=item.method;
 integrationCode.replaceChildren(verb,document.createTextNode(item.request));
 integrationFields.replaceChildren(...item.fields.map(field=>{const chip=document.createElement("span");chip.textContent=field;return chip;}));
 integrationSteps.forEach((step,i)=>step.querySelector("b").textContent=item.labels[i]);
 integrationButtons.forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.integration===mode)));
 setSymbol(integrationSymbol,integrationSymbols[mode][0]);
 paintStages(integrationSteps,-1);integrationStatus.textContent="Illustrative flow. No network call is made.";integrationCaption.textContent=item.caption;
}
async function playIntegration(){
 const run=++integrationRun,item=integrationExamples[integrationMode];
 cancelDelay(integration);
 for(let i=0;i<item.messages.length;i++){
  if(run!==integrationRun)return;
  paintStages(integrationSteps,i);integrationStatus.textContent=item.messages[i];
  setSymbol(integrationSymbol,integrationSymbols[integrationMode][i]);
  replayAnimation(integrationSymbol,"symbol-response");
  await wait(integration,850);
 }
 if(run!==integrationRun)return;
 paintStages(integrationSteps,integrationSteps.length);integrationStatus.textContent="Illustration complete. No request or delivery occurred.";
}
for(const button of integrationButtons){button.disabled=false;button.addEventListener("click",()=>selectIntegration(button.dataset.integration));}
integrationReplay.disabled=false;integrationReplay.addEventListener("click",()=>void playIntegration());
selectIntegration("receipt");

const platformValidator=document.querySelector("#platform-validator");
const platformProvider=document.querySelector("#platform-provider");
const platformStatus=document.querySelector("#platform-status");
const platformLedger=document.querySelector("#platform-ledger");
const monitorRuntime=document.querySelector("#monitor-runtime");
async function readPlatform(){
  try{
    const response=await fetch("/api/platform",{cache:"no-store",signal:AbortSignal.timeout(6000)});
    if(!response.ok)throw Error("Status unavailable");
    const data=await response.json();
    platformValidator.textContent=data.validator==="ready"?"Ready":"Unavailable";
    platformValidator.dataset.state=data.validator==="ready"?"ready":"unavailable";
    platformProvider.textContent=data.provider==="configured"?"Configured":"Not configured";
    platformProvider.dataset.state=data.provider==="configured"?"configured":"not_configured";
    const ledgerStates={ready:"Ready",not_configured:"Not enabled",migration_required:"Migration required",unsafe_role:"Role rejected",unsafe_schema:"Schema rejected",unavailable:"Unavailable"};
    platformLedger.textContent=ledgerStates[data.ledgerDatabase]||"Unknown";
    platformLedger.dataset.state=data.ledgerDatabase||"unknown";
    const monitorStates={not_enabled:"Background monitoring is not enabled.",misconfigured:"Background monitor configuration is invalid.",starting:"Background monitor is starting.",waiting_database:"Background monitor is waiting for the ledger.",standby:"Background monitor is on standby; another worker holds the lease.",running:"Background monitor has completed a cycle for configured organizations.",degraded:"Background monitor reports an incomplete cycle.",stalled:"Background monitor has not reported a recent cycle.",failed:"Background monitor failed.",stopped:"Background monitor stopped."};
    monitorRuntime.textContent=monitorStates[data.backgroundMonitoring]||"Background monitor status unknown.";
    platformStatus.textContent="Server-reported configuration. Provider connectivity and transaction confirmation are checked separately.";
  }catch{
    monitorRuntime.textContent="Background monitor status unknown.";
    platformValidator.textContent="Unknown";platformProvider.textContent="Unknown";platformLedger.textContent="Unknown";
    platformStatus.textContent="Runtime status could not be retrieved. No live availability is inferred.";
  }
}
readPlatform();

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
  panel.classList.remove("is-simulating");
  status.textContent = "Simulation only. No funds are sent.";
}

share.disabled = false;
simulate.disabled = false;
share.addEventListener("input", updateSplit);
simulate.addEventListener("click", () => {
  panel.classList.remove("is-simulating");
  void panel.offsetWidth;
  panel.classList.add("is-simulating");
  status.textContent = `Simulated: ${agency.textContent} ADA to the agency and ${collaborator.textContent} ADA to the collaborator.`;
});
updateSplit();

const workflowSteps = document.querySelectorAll(".workflow-step");

function playStep(step) {
  step.classList.remove("is-playing");
  void step.offsetWidth;
  step.classList.add("is-playing");
}

const stepObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) {
      playStep(target);
      stepObserver.unobserve(target);
    }
  }
}, { threshold: 0.5 });

for (const step of workflowSteps) {
  const replay = step.querySelector(".replay");
  replay.disabled = false;
  replay.addEventListener("click", () => {
    stepObserver.unobserve(step);
    playStep(step);
  });
  stepObserver.observe(step);
}

// A replayable explanation, never presented as a live verification result.
const demo=document.querySelector("#evidence-demo");
const demoSteps=[...demo.querySelectorAll("[data-check]")];
const demoStatus=document.querySelector("#evidence-status");
const validButton=document.querySelector("#simulate-valid"),invalidButton=document.querySelector("#simulate-invalid");
let generation=0;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function runEvidenceDemo(valid){
  const run=++generation;
  const delay=matchMedia("(prefers-reduced-motion: reduce)").matches?0:720;
  for(const step of demoSteps){delete step.dataset.state;step.querySelector("[data-result]").textContent="Ready";}
  for(let index=0;index<demoSteps.length;index++){
    if(run!==generation)return;
    const step=demoSteps[index],result=step.querySelector("[data-result]");
    step.dataset.state="checking";result.textContent="Checking";
    demoStatus.textContent="Simulation: "+step.querySelector("strong").textContent;
    await wait(delay);if(run!==generation)return;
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
validButton.addEventListener("click",()=>runEvidenceDemo(true));
invalidButton.addEventListener("click",()=>runEvidenceDemo(false));

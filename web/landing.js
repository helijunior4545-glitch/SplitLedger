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

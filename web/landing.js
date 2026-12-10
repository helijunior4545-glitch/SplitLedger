const share = document.querySelector("#agency-share");
const agency = document.querySelector("#example-agency");
const collaborator = document.querySelector("#example-collaborator");
const percent = document.querySelector("#agency-percent");
const draftLink = document.querySelector("#draft-link");
const panel = document.querySelector(".split-visual");
const status = document.querySelector("#simulation-status");
const simulate = document.querySelector("#simulate-payment");

function updateSplit() {
  const agencyAmount = Number(share.value);
  const collaboratorAmount = 100 - agencyAmount;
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

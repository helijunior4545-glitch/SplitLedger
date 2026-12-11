export const maxLovelace = 45_000_000_000_000_000n;

// Canonical integer input, shared by browser CSV and persistent ledger.
export function parseLovelace(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,16}$/.test(value)) throw new Error("Invalid lovelace amount");
  const amount=BigInt(value);
  if (String(amount)!==value || amount>maxLovelace) throw new Error("Invalid lovelace amount or exceeds maximum");
  return amount;
}

export function validateLovelacePair(agencyValue,collaboratorValue,minimum=1n) {
  const agency=parseLovelace(agencyValue),collaborator=parseLovelace(collaboratorValue);
  if (agency<minimum || collaborator<minimum) throw new Error("Payout below minimum");
  if (agency+collaborator>maxLovelace) throw new Error("Combined amount exceeds maximum");
  return {agency,collaborator,total:agency+collaborator};
}

export function parseAda(value) {
  if (typeof value !== "string" || !/^\d{1,11}(\.\d{1,6})?$/.test(value)) {
    throw new Error("Enter an ADA amount with up to six decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  const lovelace = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (lovelace < 1n || lovelace > maxLovelace) {
    throw new Error("Enter an ADA amount within the supported range.");
  }
  return lovelace;
}

export function createInvoice(input) {
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  if (!reference || reference.length > 80) {
    throw new Error("Enter an invoice reference of up to 80 characters.");
  }
  const agencyAmount = parseAda(input.agencyAmount);
  const collaboratorAmount = parseAda(input.collaboratorAmount);
  if (agencyAmount + collaboratorAmount > maxLovelace) {
    throw new Error("The invoice total exceeds the supported range.");
  }
  return { reference, agencyAmount, collaboratorAmount, total: agencyAmount + collaboratorAmount };
}

export function formatAda(lovelace) {
  const fraction = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return [lovelace / 1_000_000n, fraction].filter(String).join(".");
}

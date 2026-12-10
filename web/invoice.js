const maxLovelace = 45_000_000_000_000_000n;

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

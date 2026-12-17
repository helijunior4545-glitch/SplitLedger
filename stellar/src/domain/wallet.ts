import { createHash, createPublicKey, verify } from "node:crypto";
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const prefix = Buffer.from("302a300506032b6570032100", "hex");
export function decodeStellarAddress(address: unknown): Buffer {
  if (typeof address !== "string" || !/^G[A-Z2-7]{55}$/.test(address))
    throw new Error("Invalid Stellar address");
  let value = 0,
    bits = 0;
  const bytes: number[] = [];
  for (const char of address) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
    }
  }
  const raw = Buffer.from(bytes);
  let crc = 0;
  for (const byte of raw.subarray(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++)
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  if (raw.length !== 35 || raw[0] !== 48 || raw.readUInt16LE(33) !== crc)
    throw new Error("Invalid Stellar address");
  return raw.subarray(1, 33);
}
export function isStellarAddress(address: unknown): boolean {
  try {
    decodeStellarAddress(address);
    return true;
  } catch {
    return false;
  }
}
export function verifySep53(
  address: unknown,
  message: unknown,
  signature: unknown,
): boolean {
  try {
    if (
      typeof message !== "string" ||
      typeof signature !== "string" ||
      !/^[A-Za-z0-9+/]{86}==$/.test(signature)
    )
      return false;
    const bytes = Buffer.from(signature, "base64");
    if (bytes.length !== 64 || bytes.toString("base64") !== signature)
      return false;
    const key = createPublicKey({
      key: Buffer.concat([prefix, decodeStellarAddress(address)]),
      format: "der",
      type: "spki",
    });
    const digest = createHash("sha256")
      .update("Stellar Signed Message:\n")
      .update(message, "utf8")
      .digest();
    return verify(null, digest, key, bytes);
  } catch {
    return false;
  }
}

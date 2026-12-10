import test from "node:test";
import assert from "node:assert/strict";
import { canonicalAddress,toPaymentAddress } from "./organization-payments.js";
test("canonical testnet payment address round trip",()=>{
 const hex="60"+"ab".repeat(28),addr=toPaymentAddress(hex);
 assert.equal(canonicalAddress(addr),addr);
 for(const invalid of [addr.toUpperCase(),addr.slice(0,-1)+"!", "addr1bad","",null])assert.throws(()=>canonicalAddress(invalid));
 assert.throws(()=>toPaymentAddress("61"+"ab".repeat(28)));
});

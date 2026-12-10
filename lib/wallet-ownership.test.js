import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync,sign } from "node:crypto";
import cbor from "cbor";
import blake from "blakejs";
import { paymentAddress,verifyWalletProof } from "./wallet-ownership.js";
export function signingFixture(){
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const raw=publicKey.export({type:"spki",format:"der"}).subarray(-32);
 const address=Buffer.concat([Buffer.from([0x60]),Buffer.from(blake.blake2b(raw,undefined,28))]);
 const addressHex=address.toString("hex");
 function proof(payloadHex,override={}){
  const payload=Buffer.from(payloadHex,"hex");
  const protectedBytes=cbor.encode(new Map([[1,-8],["address",override.address??address]]));
  const signature=sign(null,cbor.encode(["Signature1",protectedBytes,Buffer.alloc(0),payload]),privateKey);
  return {key:cbor.encode(new Map([[1,1],[3,-8],[-1,6],[-2,raw]])).toString("hex"),signature:cbor.encode([protectedBytes,new Map([["hashed",override.hashed??false]]),payload,signature]).toString("hex")};
 }
 return {addressHex,proof};
}
test("valid CIP-30 COSE signature binds payment key and exact payload",()=>{
 const f=signingFixture(),p=Buffer.from("SplitLedger challenge").toString("hex");
 const result=verifyWalletProof(f.addressHex,p,f.proof(p));
 assert.equal(result.paymentKeyHash,f.addressHex.slice(2));assert.match(result.proofDigest,/^[a-f0-9]{64}$/);
});
test("reject victim address, changed payload and hashed mode",()=>{
 const a=signingFixture(),b=signingFixture(),p="abcd";
 assert.throws(()=>verifyWalletProof(b.addressHex,p,a.proof(p)));
 assert.throws(()=>verifyWalletProof(a.addressHex,"abce",a.proof(p)));
 assert.throws(()=>verifyWalletProof(a.addressHex,p,a.proof(p,{address:Buffer.from(b.addressHex,"hex")})));
 assert.throws(()=>verifyWalletProof(a.addressHex,p,a.proof(p,{hashed:true})));
});
test("reject mainnet, reward and script addresses, malformed hex and oversized COSE",()=>{
 const f=signingFixture();
 for(const prefix of ["61","70","e0","40"])assert.throws(()=>paymentAddress(prefix+f.addressHex.slice(2)));
 assert.throws(()=>paymentAddress("zzz"));
 assert.throws(()=>verifyWalletProof(f.addressHex,"abcd",{key:"aa".repeat(513),signature:"aa"}));
 assert.throws(()=>verifyWalletProof(f.addressHex,"abcd",{key:"ff",signature:"ff"}));
});

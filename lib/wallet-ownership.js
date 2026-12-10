import { createHash,createPublicKey,randomBytes,randomUUID,verify } from "node:crypto";
import cbor from "cbor";
import blake from "blakejs";
import { AccessDenied } from "./ledger-auth.js";
import { withBrowserSession,publicOrigin } from "./enterprise-identity.js";

export class WalletProofError extends Error {
 constructor(message,status=400){super(message);this.status=status;}
}
const fail=()=>{throw new WalletProofError("Wallet signature or address does not match the challenge.");};
function bytes(hex,max){
 if(typeof hex!=="string"||hex.length<2||hex.length>max*2||hex.length%2||!/^[0-9a-f]+$/.test(hex))fail();
 return Buffer.from(hex,"hex");
}
export function paymentAddress(hex){
 const address=bytes(hex,57),type=address[0]>>4,network=address[0]&15;
 if(network!==0||!((type===0||type===2)&&address.length===57||type===6&&address.length===29))throw new WalletProofError("Use a key-controlled Cardano testnet base or enterprise payment address.");
 return address;
}
const equal=(a,b)=>Buffer.isBuffer(a)&&a.equals(b);
const map=v=>v instanceof Map;
function decode(value){return cbor.decodeFirstSync(value,{preferMap:true,preventDuplicateKeys:true,max_depth:8});}
export function verifyWalletProof(addressHex,payloadHex,proof){
 const address=paymentAddress(addressHex),payload=bytes(payloadHex,2048);
 const keyBytes=bytes(proof?.key,512),signatureBytes=bytes(proof?.signature,4096);
 try{
  const key=decode(keyBytes);let sign=decode(signatureBytes);
  if(sign instanceof cbor.Tagged){if(sign.tag!==18)fail();sign=sign.value;}
  if(!map(key)||key.get(1)!==1||key.get(3)!==-8||key.get(-1)!==6||key.has(-4)||!Array.isArray(sign)||sign.length!==4)fail();
  const raw=key.get(-2);
  if(!Buffer.isBuffer(raw)||raw.length!==32)fail();
  const paymentHash=Buffer.from(blake.blake2b(raw,undefined,28));
  if(!paymentHash.equals(address.subarray(1,29)))fail();
  const [protectedBytes,unprotected,signedPayload,signature]=sign;
  if(!Buffer.isBuffer(protectedBytes)||!map(unprotected)||unprotected.get("hashed")!==false||unprotected.has(1)||unprotected.has("address")||!equal(signedPayload,payload)||!Buffer.isBuffer(signature)||signature.length!==64)fail();
  const headers=decode(protectedBytes);
  if(!map(headers)||headers.get(1)!==-8||!equal(headers.get("address"),address)||headers.has(2)||headers.has("hashed"))fail();
  if(key.has(2)&&!equal(key.get(2),address))fail();
  if(headers.has(4)&&!equal(headers.get(4),address))fail();
  if(unprotected.has(4)&&!equal(unprotected.get(4),address))fail();
  const spki=Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),raw]);
  const publicKey=createPublicKey({key:spki,format:"der",type:"spki"});
  if(!verify(null,cbor.encode(["Signature1",protectedBytes,Buffer.alloc(0),payload]),publicKey,signature))fail();
  return {paymentKeyHash:paymentHash.toString("hex"),proofDigest:createHash("sha256").update(cbor.encode([keyBytes,signatureBytes])).digest("hex")};
 }catch(error){if(error instanceof WalletProofError)throw error;fail();}
}
function owner(actor){if(actor.role!=="owner")throw new AccessDenied();}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function id(value){if(typeof value!=="string"||!uuid.test(value))throw new WalletProofError("Invalid identifier.");return value;}
export function createWalletChallenge(pool,token,addressHex,origin){
 paymentAddress(addressHex);
 if(!publicOrigin(origin))throw new WalletProofError("Wallet origin unavailable.",503);
 return withBrowserSession(pool,token,async(client,actor,session)=>{
  owner(actor);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,771))",[actor.tenantId]);
  const count=(await client.query("SELECT count(*)::int AS n FROM sl_wallet_challenges WHERE tenant_id=$1 AND created_at>now()-interval '1 minute'",[actor.tenantId])).rows[0].n;
  if(count>=10)throw new WalletProofError("Too many challenges. Try again shortly.",429);
  const challengeId=randomUUID();
  const payloadHex=Buffer.from(JSON.stringify({domain:"SplitLedger wallet ownership v1",origin,network:"cardano-testnet",tenant:actor.tenantId,session,challenge:challengeId,address:addressHex,nonce:randomBytes(32).toString("hex"),expiresInSeconds:300}),"utf8").toString("hex");
  const row=(await client.query("INSERT INTO sl_wallet_challenges(tenant_id,id,session_id,address_hex,payload_hex,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes') RETURNING expires_at",[actor.tenantId,challengeId,session,addressHex,payloadHex])).rows[0];
  return {challengeId,payloadHex,expiresAt:row.expires_at};
 });
}
export function confirmWalletChallenge(pool,token,input){
 const challengeId=id(input?.challengeId);
 return withBrowserSession(pool,token,async(client,actor,session)=>{
  owner(actor);
  const row=(await client.query("SELECT * FROM sl_wallet_challenges WHERE tenant_id=$1 AND id=$2 AND session_id=$3 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[actor.tenantId,challengeId,session])).rows[0];
  if(!row)throw new WalletProofError("Challenge expired, consumed or unavailable.",409);
  const proof=verifyWalletProof(row.address_hex,row.payload_hex,input);
  const consumed=await client.query("UPDATE sl_wallet_challenges SET consumed_at=now() WHERE tenant_id=$1 AND id=$2 AND expires_at>now() AND consumed_at IS NULL RETURNING id",[actor.tenantId,challengeId]);
  if(!consumed.rowCount)throw new WalletProofError("Challenge expired or consumed.",409);
  const inserted=await client.query("INSERT INTO sl_verified_wallets(tenant_id,id,challenge_id,address_hex,payment_key_hash,subject,proof_digest) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,address_hex) WHERE revoked_at IS NULL DO NOTHING RETURNING id",[actor.tenantId,randomUUID(),challengeId,row.address_hex,proof.paymentKeyHash,actor.subject,proof.proofDigest]);
  if(!inserted.rowCount)return {status:"already_verified"};
  return {status:"verified",id:inserted.rows[0].id};
 });
}
export function listVerifiedWallets(pool,token){
 return withBrowserSession(pool,token,async(client,actor)=>(await client.query("SELECT id,address_hex,payment_key_hash,subject,proof_digest,verified_at,revoked_at FROM sl_verified_wallets WHERE tenant_id=$1 ORDER BY verified_at DESC,id LIMIT 100",[actor.tenantId])).rows);
}
export function revokeVerifiedWallet(pool,token,walletId){
 id(walletId);
 return withBrowserSession(pool,token,async(client,actor)=>{
  owner(actor);
  const result=await client.query("UPDATE sl_verified_wallets SET revoked_at=now() WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING id",[actor.tenantId,walletId]);
  if(!result.rowCount)throw new WalletProofError("Wallet binding not found.",404);
  return {status:"revoked"};
 });
}

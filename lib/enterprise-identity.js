import { timingSafeEqual, randomUUID } from "node:crypto";
import { createLedgerCredential, parseLedgerAuthorization, withLedgerAccess, AccessDenied } from "./ledger-auth.js";

export const sessionCookieName="__Host-sl_session";
export const sessionSeconds=8*60*60;
const roles=["owner","operator","viewer"];
export function publicOrigin(value){
  if(!value)return null;
  let parsed;
  try{parsed=new URL(value);}catch{throw Error("Invalid account origin");}
  if(parsed.protocol!=="https:"||parsed.origin!==value||parsed.username||parsed.password)throw Error("Account origin must be an exact HTTPS origin");
  return parsed.origin;
}
export function requireOrigin(expected,actual){
  if(!expected||actual!==expected)throw new AccessDenied();
}
export function sessionCookie(token,maxAge=sessionSeconds){
  if(token)parseSession(token);
  return sessionCookieName+"="+(token||"")+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+(token?maxAge:0);
}
export function readSessionCookie(header){
  if(typeof header!=="string")throw new AccessDenied();
  const matches=header.split(";").map(s=>s.trim()).filter(s=>s.startsWith(sessionCookieName+"="));
  if(matches.length!==1)throw new AccessDenied();
  const token=matches[0].slice(sessionCookieName.length+1);
  parseSession(token);
  return token;
}
function parseSession(token){
  if(typeof token!=="string"||!token.startsWith("sls_"))throw new AccessDenied();
  return parseLedgerAuthorization("Bearer slp_"+token.slice(4));
}
export async function provisionOrganization(client,name,subject){
  if(typeof name!=="string"||!name.trim()||name.trim().length>160||typeof subject!=="string"||!subject.trim()||subject.trim().length>255)throw Error("Invalid organization or owner");
  const tenantId=randomUUID(),credential=createLedgerCredential(tenantId);
  try{
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path=pg_catalog,public");
    await client.query("SELECT set_config('splitledger.tenant_id',$1,true)",[tenantId]);
    await client.query("INSERT INTO sl_tenants(id,name) VALUES($1,$2)",[tenantId,name.trim()]);
    await client.query("INSERT INTO sl_memberships(tenant_id,subject,role) VALUES($1,$2,'owner')",[tenantId,subject.trim()]);
    await client.query("INSERT INTO sl_api_credentials(tenant_id,id,subject,secret_digest,expires_at) VALUES($1,$2,$3,$4,now()+interval '7 days')",[tenantId,credential.id,subject.trim(),credential.secretDigest]);
    await client.query("COMMIT");
    return {tenantId,credentialId:credential.id,accessKey:credential.token};
  }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
}
export async function issueBrowserSession(client,tenantId,credentialId){
  const session=createLedgerCredential(tenantId);
  const inserted=await client.query("INSERT INTO sl_browser_sessions(tenant_id,id,credential_id,secret_digest,expires_at) SELECT tenant_id,$3,id,$4,LEAST(expires_at,now()+interval '8 hours') FROM sl_api_credentials WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL AND expires_at>now() RETURNING expires_at",[tenantId,credentialId,session.id,session.secretDigest]);
  if(!inserted.rowCount)throw new AccessDenied();
  return "sls_"+session.token.slice(4);
}
export async function openBrowserSession(pool,accessKey){
  const header="Bearer "+(typeof accessKey==="string"?accessKey:"");
  const source=parseLedgerAuthorization(header);
  return withLedgerAccess(pool,header,roles,(client,actor)=>issueBrowserSession(client,actor.tenantId,source.id));
}
// Session scope and current membership are resolved in the same database transaction.
export async function withBrowserSession(pool,token,operation){
  const s=parseSession(token);
  const client=await pool.connect();let discard=false;
  try{
    await client.query("BEGIN");
    await client.query("SELECT set_config('splitledger.tenant_id',$1,true)",[s.tenantId]);
    const row=(await client.query("SELECT s.secret_digest,c.subject,m.role,t.name FROM sl_browser_sessions s JOIN sl_api_credentials c ON c.tenant_id=s.tenant_id AND c.id=s.credential_id JOIN sl_memberships m ON m.tenant_id=c.tenant_id AND m.subject=c.subject JOIN sl_tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND c.revoked_at IS NULL AND c.expires_at>now()",[s.tenantId,s.id])).rows[0];
    if(!row||!Buffer.isBuffer(row.secret_digest)||row.secret_digest.length!==32||!timingSafeEqual(s.digest,row.secret_digest)||!roles.includes(row.role))throw new AccessDenied();
    const actor={tenantId:s.tenantId,subject:row.subject,role:row.role,organization:row.name};
    const result=await operation(client,actor,s.id);
    await client.query("COMMIT");return result;
  }catch(error){try{await client.query("ROLLBACK");}catch{discard=true;}throw error;}
  finally{client.release(discard);}
}
export const browserIdentity=(pool,token)=>withBrowserSession(pool,token,async(_,actor)=>actor);
export const closeBrowserSession=(pool,token)=>withBrowserSession(pool,token,async(client,actor,id)=>{
  await client.query("UPDATE sl_browser_sessions SET revoked_at=now() WHERE tenant_id=$1 AND id=$2",[actor.tenantId,id]);
});

import { createLedgerCredential } from "./ledger-auth.js";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function credentialCommand(env,args){
 const tenantId=env.SPLITLEDGER_CREDENTIAL_TENANT;
 if(typeof tenantId!=="string"||!uuid.test(tenantId)||env.SPLITLEDGER_CONFIRM_TENANT!==tenantId)throw Error("Explicit tenant confirmation required");
 const [action,...extra]=args;
 if(extra.length||!["list","issue","revoke"].includes(action))throw Error("Expected list, issue or revoke");
 const subject=env.SPLITLEDGER_CREDENTIAL_SUBJECT;
 const credentialId=env.SPLITLEDGER_CREDENTIAL_ID;
 if(action==="issue"&&(typeof subject!=="string"||!subject.trim()||subject.length>255))throw Error("Existing member subject required");
 if(action==="revoke"&&(typeof credentialId!=="string"||!uuid.test(credentialId)))throw Error("Credential ID required");
 return {tenantId,action,subject,credentialId};
}
// This is an administrative operation, never exposed through the HTTP runtime.
export async function manageCredential(client,{tenantId,action,subject,credentialId}){
 if(typeof tenantId!=="string"||!uuid.test(tenantId)||!["list","issue","revoke"].includes(action))throw Error("Invalid administrative operation");
 if(action==="issue"&&(typeof subject!=="string"||!subject.trim()||subject.length>255))throw Error("Invalid subject");
 if(action==="revoke"&&(typeof credentialId!=="string"||!uuid.test(credentialId)))throw Error("Invalid credential ID");
 try{
  await client.query(action==="list"?"BEGIN READ ONLY":"BEGIN");
  await client.query("SET LOCAL search_path=pg_catalog,public");
  await client.query("SELECT set_config('splitledger.tenant_id',$1,true)",[tenantId]);
  if(!(await client.query("SELECT id FROM public.sl_tenants WHERE id=$1",[tenantId])).rowCount)throw Error("Tenant does not exist");
  let result;
  if(action==="list"){
   const rows=(await client.query("SELECT c.id,c.subject,m.role,c.created_at,c.expires_at,c.revoked_at FROM public.sl_api_credentials c JOIN public.sl_memberships m ON m.tenant_id=c.tenant_id AND m.subject=c.subject WHERE c.tenant_id=$1 ORDER BY c.created_at DESC,c.id LIMIT 201",[tenantId])).rows;
   result={action,tenantId,credentials:rows.slice(0,200),truncated:rows.length>200};
  }else if(action==="issue"){
   // Serialize issuance for the same membership, with a bounded number of active keys.
   const member=(await client.query("SELECT role FROM public.sl_memberships WHERE tenant_id=$1 AND subject=$2 FOR UPDATE",[tenantId,subject])).rows[0];
   if(!member)throw Error("Existing membership required");
   const active=(await client.query("SELECT count(*)::int AS count FROM public.sl_api_credentials WHERE tenant_id=$1 AND subject=$2 AND revoked_at IS NULL AND expires_at>now()",[tenantId,subject])).rows[0].count;
   if(active>=5)throw Error("Active credential limit reached");
   const credential=createLedgerCredential(tenantId);
   const row=(await client.query("INSERT INTO public.sl_api_credentials(tenant_id,id,subject,secret_digest,expires_at) VALUES($1,$2,$3,$4,now()+interval '7 days') RETURNING expires_at",[tenantId,credential.id,subject,credential.secretDigest])).rows[0];
   result={action,tenantId,subject,role:member.role,credentialId:credential.id,expiresAt:row.expires_at,accessKey:credential.token};
  }else{
   const row=(await client.query("UPDATE public.sl_api_credentials SET revoked_at=coalesce(revoked_at,now()) WHERE tenant_id=$1 AND id=$2 RETURNING subject,revoked_at",[tenantId,credentialId])).rows[0];
   if(!row)throw Error("Credential not found");
   result={action,tenantId,credentialId,subject:row.subject,revokedAt:row.revoked_at};
  }
  await client.query("COMMIT");return result;
 }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
}

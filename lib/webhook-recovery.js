import { withBrowserSession } from "./enterprise-identity.js";
import { AccessDenied } from "./ledger-auth.js";
import { PaymentError } from "./organization-payments.js";
import { webhookConfig } from "./webhook-delivery.js";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function requeueWebhook(pool,token,input,targets=()=>webhookConfig()){
 const id=input?.invoiceId,sequence=input?.sequence;
 if(typeof id!=="string"||!uuid.test(id)||typeof sequence!=="string"||!/^[1-9][0-9]{0,18}$/.test(sequence)||BigInt(sequence)>9223372036854775807n||input.confirm!==true)throw new PaymentError("Confirm the exact delivery event to requeue.");
 return withBrowserSession(pool,token,async(client,actor)=>{
  if(actor.role!=="owner")throw new AccessDenied();
  if(!targets().some(target=>target.tenantId===actor.tenantId))throw new PaymentError("No enabled administrator-approved webhook destination.",409);
  const row=(await client.query("SELECT state,attempts FROM sl_webhook_outbox WHERE tenant_id=$1 AND invoice_id=$2 AND sequence=$3 FOR UPDATE",[actor.tenantId,id,sequence])).rows[0];
  if(!row)throw new PaymentError("Delivery not found.",404);
  if(row.state!=="dead"||row.attempts!==8)throw new PaymentError("Only exhausted deliveries can be requeued.",409);
  const count=(await client.query("SELECT count(*)::int AS count FROM sl_webhook_recoveries WHERE tenant_id=$1 AND invoice_id=$2 AND sequence=$3",[actor.tenantId,id,sequence])).rows[0].count;
  if(count>=2)throw new PaymentError("Manual recovery limit reached; contact the administrator.",409);
  await client.query("INSERT INTO sl_webhook_recoveries(tenant_id,invoice_id,sequence,recovery,subject,previous_attempts) VALUES($1,$2,$3,$4,$5,8)",[actor.tenantId,id,sequence,count+1,actor.subject]);
  await client.query("UPDATE sl_webhook_outbox SET state='pending',attempts=0,next_attempt_at=now(),delivered_at=NULL,lease_id=NULL,lease_until=NULL WHERE tenant_id=$1 AND invoice_id=$2 AND sequence=$3",[actor.tenantId,id,sequence]);
  return {status:"pending",recovery:count+1,eventId:actor.tenantId+":"+id+":"+sequence};
 });
}

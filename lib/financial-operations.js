import { withBrowserSession } from "./enterprise-identity.js";
import { PaymentError } from "./organization-payments.js";

const states=["draft","issuing","issued","confirming","verified","cancelled","mismatch","rolled_back"];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const reasons = [
  "invoice_mismatch", "chain_rollback", "review_required", "provider_unavailable",
  "not_found", "stale_observation", "confirmation_unverified",
];

// Fixed aliases i (invoice) and m (current-version observation); no user SQL.
export const chainExceptionSql=`CASE
        WHEN i.state='mismatch' THEN 'invoice_mismatch'
        WHEN i.state='rolled_back' THEN 'chain_rollback'
        WHEN m.status IN ('review_required','provider_unavailable','not_found') THEN m.status
        WHEN i.state IN ('issuing','issued','confirming','verified')
          AND (m.checked_at IS NULL OR m.checked_at<now()-interval '5 minutes') THEN 'stale_observation'
        WHEN i.state='verified' AND NOT coalesce(m.status='verified' AND m.confirmations>=8,false) THEN 'confirmation_unverified'
      END`;

export function operationFilters(params) {
  const filter = params.get("filter") ?? "all";
  const cursor = params.get("cursor");
  const limit = params.get("limit") ?? "25";
  const reason = params.get("reason");
  if (!["all", "attention", ...states].includes(filter) ||
      (cursor !== null && !uuid.test(cursor)) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit) ||
      (reason !== null && (filter !== "attention" || !reasons.includes(reason)))) {
    throw new PaymentError("Invalid ledger filter or page.");
  }
  return { filter, cursor, limit: Number(limit), reason };
}
// Financial totals are strings, not floating-point amounts or wallet balances.
// One SQL statement gives metrics and the selected page the same MVCC snapshot.
export function readOperations(pool,token,params,access=withBrowserSession){
 const {filter,cursor,limit,reason}=operationFilters(params);
 const invoice=params.get("invoice");
 if(invoice!==null&&!uuid.test(invoice))throw new PaymentError("Invalid invoice identifier.");
 return access(pool,token,async(client,actor)=>{
  if(cursor!==null){
   const exists=await client.query("SELECT 1 FROM sl_invoices WHERE tenant_id=$1 AND id=$2",[actor.tenantId,cursor]);
   if(!exists.rowCount)throw new PaymentError("Invalid page cursor.",400);
  }
  const result=await client.query(`
   WITH classified AS (
    SELECT i.id,i.reference,i.customer_reference,i.order_reference,i.network,i.state,i.agency_lovelace::text,i.collaborator_lovelace::text,
      i.agency_address,i.collaborator_address,i.invoice_output,i.payment_hash,i.version::text,i.created_at,i.updated_at,
      m.status AS observation,m.confirmations,m.checked_at,
      (i.state='verified' AND coalesce(m.status='verified' AND m.confirmations>=8 AND m.checked_at>=now()-interval '5 minutes',false)) AS recently_verified,
      ${chainExceptionSql} AS exception_reason
    FROM sl_invoices i LEFT JOIN sl_monitor_observations m
      ON m.tenant_id=i.tenant_id AND m.invoice_id=i.id AND m.invoice_version=i.version
    WHERE i.tenant_id=$1
   ), scoped AS (
    SELECT *, exception_reason IS NOT NULL AS attention FROM classified
   ), exception_counts AS (
    SELECT exception_reason, count(*)::text AS count FROM scoped
    WHERE attention GROUP BY exception_reason
   ), totals AS (
    SELECT count(*)::text AS total_count,
      count(*) FILTER(WHERE state='verified')::text AS verified_count,
      count(*) FILTER(WHERE recently_verified)::text AS recent_count,
      count(*) FILTER(WHERE state IN ('issuing','issued','confirming'))::text AS pending_count,
      count(*) FILTER(WHERE attention)::text AS attention_count,
      coalesce(sum(agency_lovelace::numeric+collaborator_lovelace::numeric) FILTER(WHERE state='verified'),0)::text AS verified_lovelace,
      coalesce(sum(agency_lovelace::numeric+collaborator_lovelace::numeric) FILTER(WHERE recently_verified),0)::text AS recent_lovelace,
      coalesce(sum(agency_lovelace::numeric) FILTER(WHERE state='verified'),0)::text AS agency_verified_lovelace,
      coalesce(sum(collaborator_lovelace::numeric) FILTER(WHERE state='verified'),0)::text AS collaborator_verified_lovelace,
      coalesce(sum(agency_lovelace::numeric) FILTER(WHERE state IN ('issued','confirming')),0)::text AS agency_pending_lovelace,
      coalesce(sum(collaborator_lovelace::numeric) FILTER(WHERE state IN ('issued','confirming')),0)::text AS collaborator_pending_lovelace,
      count(*) FILTER(WHERE state='issuing')::text AS issuing_count
    FROM scoped
   ), delivery_totals AS (
    SELECT count(*) FILTER(WHERE state='pending')::text AS pending,
      count(*) FILTER(WHERE state='sending')::text AS sending,
      count(*) FILTER(WHERE state='delivered')::text AS delivered,
      count(*) FILTER(WHERE state='dead')::text AS dead
    FROM sl_webhook_outbox WHERE tenant_id=$1
   ), wallet_totals AS (
    SELECT count(*) FILTER(WHERE revoked_at IS NULL)::text AS active,
      count(*) FILTER(WHERE revoked_at IS NOT NULL)::text AS revoked
    FROM sl_verified_wallets WHERE tenant_id=$1
   ), selected_page AS MATERIALIZED (
    SELECT * FROM scoped
    WHERE ($2='all' OR ($2='attention' AND attention) OR state=$2)
      AND ($5::text IS NULL OR exception_reason=$5)
      AND ($6::uuid IS NULL OR id=$6)
      AND ($3::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM scoped WHERE id=$3))
    ORDER BY created_at DESC,id DESC LIMIT $4
   ), page AS (
    SELECT i.*,
      posting.external_reference AS posting_reference,posting.recorded_at AS posted_at,
      CASE WHEN posting.sequence IS NOT NULL THEN
        CASE WHEN i.state='verified' AND posting.sequence=confirmation.sequence THEN 'posted' ELSE 'review' END
      WHEN i.state='verified' THEN 'awaiting_posting' END AS posting_status,
      confirmation.delivery_state,
      EXISTS(SELECT 1 FROM sl_payment_events p WHERE p.tenant_id=$1 AND p.invoice_id=i.id AND p.kind='issuance_prepared') AS prepared_issuance
    FROM selected_page i
    LEFT JOIN sl_financial_postings posting ON posting.tenant_id=$1 AND posting.invoice_id=i.id
    LEFT JOIN LATERAL (
      SELECT w.sequence,w.state AS delivery_state FROM sl_webhook_outbox w
      WHERE w.tenant_id=$1 AND w.invoice_id=i.id ORDER BY w.sequence DESC LIMIT 1
    ) confirmation ON true
   )
   SELECT to_jsonb(totals) AS summary,to_jsonb(delivery_totals) AS deliveries,to_jsonb(wallet_totals) AS wallets,now() AS as_of,
     coalesce((SELECT jsonb_object_agg(exception_reason,count) FROM exception_counts),'{}'::jsonb) AS exceptions,
     coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY created_at DESC,id DESC) FROM page),'[]'::jsonb) AS invoices
   FROM totals CROSS JOIN delivery_totals CROSS JOIN wallet_totals
  `,[actor.tenantId,filter,cursor,limit+1,reason,invoice]);
  const {summary,deliveries,wallets,as_of,invoices,exceptions}=result.rows[0];
  const hasMore=invoices.length>limit,rows=invoices.slice(0,limit);
  return {summary,deliveries,wallets,exceptions,asOf:as_of,rows,nextCursor:hasMore?rows.at(-1).id:null};
 });
}
export function readInvoiceAudit(pool,token,id,access=withBrowserSession){
 if(typeof id!=="string"||!uuid.test(id))throw new PaymentError("Invalid invoice identifier.");
 return access(pool,token,async(client,actor)=>{
  const result=await client.query(`
    SELECT i.id,i.reference,i.customer_reference,i.order_reference,i.network,i.state,i.version::text,i.invoice_output,i.payment_hash,i.created_at,
      i.agency_address,i.collaborator_address,i.agency_lovelace::text,i.collaborator_lovelace::text,
      (SELECT jsonb_build_object('sequence',p.sequence::text,'externalReference',p.external_reference,'recordedAt',p.recorded_at,'subject',p.subject,
        'needsReview',i.state<>'verified' OR p.sequence IS DISTINCT FROM
          (SELECT max(w.sequence) FROM sl_webhook_outbox w WHERE w.tenant_id=i.tenant_id AND w.invoice_id=i.id))
        FROM sl_financial_postings p WHERE p.tenant_id=i.tenant_id AND p.invoice_id=i.id) AS posting,
      (SELECT jsonb_build_object('status',m.status,'confirmations',m.confirmations,'checked_at',m.checked_at) FROM sl_monitor_observations m WHERE m.tenant_id=i.tenant_id AND m.invoice_id=i.id AND m.invoice_version=i.version) AS observation,
      coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.sequence::numeric) FROM
        (SELECT sequence::text,kind,evidence,created_at FROM sl_payment_events
         WHERE tenant_id=i.tenant_id AND invoice_id=i.id ORDER BY sl_payment_events.sequence DESC LIMIT 100) e),'[]'::jsonb) AS events,
      (SELECT count(*)::text FROM sl_payment_events WHERE tenant_id=i.tenant_id AND invoice_id=i.id) AS event_count,
      coalesce((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.sequence::numeric) FROM
        (SELECT o.sequence::text,o.state,o.attempts,o.delivered_at,(SELECT count(*)::int FROM sl_webhook_recoveries r WHERE r.tenant_id=o.tenant_id AND r.invoice_id=o.invoice_id AND r.sequence=o.sequence) AS recoveries FROM sl_webhook_outbox o WHERE o.tenant_id=i.tenant_id AND o.invoice_id=i.id ORDER BY o.sequence DESC LIMIT 100) w),'[]'::jsonb) AS deliveries,
      coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.sequence::numeric,r.recovery) FROM (SELECT sequence::text,recovery,subject,previous_attempts,created_at FROM sl_webhook_recoveries WHERE tenant_id=i.tenant_id AND invoice_id=i.id ORDER BY sl_webhook_recoveries.sequence DESC,recovery DESC LIMIT 200) r),'[]'::jsonb) AS recoveries
    FROM sl_invoices i WHERE i.tenant_id=$1 AND i.id=$2
  `,[actor.tenantId,id]);
  const row=result.rows[0];if(!row)throw new PaymentError("Invoice not found.",404);
  return {schema:"splitledger.audit.v1",organizationId:actor.tenantId,invoice:{id:row.id,reference:row.reference,customerReference:row.customer_reference,orderReference:row.order_reference,network:row.network,state:row.state,version:row.version,createdAt:row.created_at,invoiceOutput:row.invoice_output,paymentHash:row.payment_hash,
   expectedPayouts:{agency:{address:row.agency_address,lovelace:row.agency_lovelace},
     collaborator:{address:row.collaborator_address,lovelace:row.collaborator_lovelace}}},posting:row.posting,observation:row.observation,events:row.events,deliveries:row.deliveries,recoveries:row.recoveries,eventCount:row.event_count,truncated:BigInt(row.event_count)>BigInt(row.events.length)};
 });
}

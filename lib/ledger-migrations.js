import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const names=["001_payment_ledger.sql","002_ledger_credentials.sql","003_monitor_observations.sql","004_browser_sessions.sql","005_wallet_ownership.sql","006_webhook_outbox.sql","007_prepared_issuance.sql","008_webhook_recoveries.sql","009_financial_postings.sql","010_invoice_batches.sql","011_self_service_accounts.sql"];
export async function migrationManifest(){
  return Promise.all(names.map(async name=>{
    const source=await readFile(new URL("../db/migrations/"+name,import.meta.url),"utf8");
    const body=source.replace(/^([\s\S]*?)\bBEGIN;\s*/, "$1").replace(/\bCOMMIT;\s*$/,"");
    if(body===source||!source.trimEnd().endsWith("COMMIT;"))throw Error("Invalid migration envelope");
    return {name,sha256:createHash("sha256").update(source).digest("hex"),body};
  }));
}
export async function applyLedgerMigrations(client,{beforeCommit=async()=>{}}={}){
  const manifest=await migrationManifest();
  try{
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path=pg_catalog,public");
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SELECT pg_advisory_xact_lock(193648317,1)");
    await client.query("CREATE TABLE IF NOT EXISTS public.sl_schema_migrations(name text PRIMARY KEY,sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), applied_at timestamptz NOT NULL DEFAULT now())");
    await client.query("REVOKE ALL ON public.sl_schema_migrations FROM PUBLIC");
    const existing=(await client.query("SELECT name,sha256 FROM public.sl_schema_migrations ORDER BY name")).rows;
    if(existing.some((r,i)=>manifest[i]?.name!==r.name||manifest[i]?.sha256!==r.sha256))throw Error("Migration history mismatch");
    for(const migration of manifest.slice(existing.length)){
      // The historical SQL envelopes are removed so schema changes and history commit atomically.
      // Explicit public search path for unqualified CREATE TABLE statements.
      await client.query("SET LOCAL search_path=public,pg_catalog");
      await client.query(migration.body);
      await client.query("SET LOCAL search_path=pg_catalog,public");
      await client.query("INSERT INTO public.sl_schema_migrations(name,sha256) VALUES($1,$2)",[migration.name,migration.sha256]);
    }
    await beforeCommit(client);
    await client.query("COMMIT");
    return {applied:manifest.length-existing.length,total:manifest.length};
  }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
}

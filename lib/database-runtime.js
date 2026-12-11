import pg from "pg";
import { migrationManifest } from "./ledger-migrations.js";

const {Pool}=pg;
export const ledgerTables=Object.freeze({
  sl_tenants:["SELECT","INSERT"],
  sl_memberships:["SELECT","INSERT"],
  sl_api_credentials:["SELECT","INSERT"],
  sl_invoices:["SELECT","INSERT","UPDATE"],
  sl_payment_events:["SELECT","INSERT"],
  sl_monitor_observations:["SELECT","INSERT","UPDATE"],
  sl_schema_migrations:["SELECT"],
  sl_browser_sessions:["SELECT","INSERT","UPDATE"],
  sl_password_accounts:["SELECT","INSERT"],
  sl_wallet_challenges:["SELECT","INSERT","UPDATE"],
  sl_verified_wallets:["SELECT","INSERT","UPDATE"],
  sl_webhook_outbox:["SELECT","INSERT","UPDATE"],
  sl_invoice_batches:["SELECT","INSERT"],
  sl_invoice_batch_items:["SELECT","INSERT"],
  sl_financial_postings:["SELECT","INSERT"],
  sl_webhook_recoveries:["SELECT","INSERT"],
});
const allPrivileges=["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER"];

export function databaseConfig(env=process.env){
  const value=env.SPLITLEDGER_DATABASE_URL;
  if(!value)return null;
  let parsed;
  try{parsed=new URL(value);}catch{throw Error("Invalid ledger database configuration");}
  if(!["postgres:","postgresql:"].includes(parsed.protocol)||!parsed.hostname||!parsed.username||!parsed.password||!parsed.pathname.slice(1)||parsed.hash)throw Error("Invalid ledger database configuration");
  // Reject libpq parameters that could override trusted pool settings.
  for(const key of parsed.searchParams.keys())if(!["sslmode"].includes(key))throw Error("Unsupported database URL parameter");
  if(parsed.searchParams.getAll("sslmode").length>1)throw Error("Duplicate sslmode parameter");
  const mode=parsed.searchParams.get("sslmode");
  if(mode&& !["verify-full","disable"].includes(mode))throw Error("Use sslmode=verify-full or disable on an explicitly isolated network");
  if(mode==="disable"&&env.SPLITLEDGER_ALLOW_PRIVATE_DB!=="1")throw Error("Unencrypted database requires explicit private-network opt-in");
  if(!mode)parsed.searchParams.set("sslmode","verify-full");
  return {connectionString:parsed.href,max:5,connectionTimeoutMillis:3000,idleTimeoutMillis:10000,
    statement_timeout:5000,query_timeout:7000,options:"-c search_path=pg_catalog,public",application_name:"splitledger-runtime"};
}

export function createLedgerPool(env=process.env){
  const config=databaseConfig(env);
  if(!config)return null;
  const pool=new Pool(config);
  pool.on("error",()=>console.error("Ledger idle connection error"));
  return pool;
}

export async function checkLedgerRuntime(pool){
  if(!pool)return "not_configured";
  const client=await pool.connect();
  let discard=false;
  try{
    await client.query("BEGIN READ ONLY");
    const role=(await client.query("SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication, EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid) AS inherited_roles, has_schema_privilege(current_user,'public','CREATE') AS schema_create, has_database_privilege(current_user,current_database(),'CREATE') AS db_create FROM pg_roles WHERE rolname=current_user")).rows[0];
    if(!role||Object.values(role).some(Boolean))return "unsafe_role";
    // Check all table privileges in one round trip, using the catalog OID.
    const tables=(await client.query(`
      SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,
        pg_has_role(current_user,c.relowner,'MEMBER') AS owner,
        ARRAY(SELECT p FROM unnest($2::text[]) AS rights(p)
          WHERE has_table_privilege(current_user,c.oid,p)) AS privileges
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relkind='r'
    `,[Object.keys(ledgerTables),allPrivileges])).rows;
    if(tables.length!==Object.keys(ledgerTables).length)return "migration_required";
    for(const t of tables){
      if(t.owner)return "unsafe_role";
      if(t.relname!=="sl_schema_migrations"&&(!t.relrowsecurity||!t.relforcerowsecurity))return "unsafe_schema";
      const required=ledgerTables[t.relname];
      if(!required||!Array.isArray(t.privileges)||t.privileges.length!==required.length||
        required.some(p=>!t.privileges.includes(p)))return "unsafe_role";
    }
    const expected=await migrationManifest();
    const actual=(await client.query("SELECT name,sha256 FROM public.sl_schema_migrations ORDER BY name")).rows;
    if(JSON.stringify(actual)!==JSON.stringify(expected.map(({name,sha256})=>({name,sha256}))))return "migration_required";
    return "ready";
  }finally{
    try{await client.query("ROLLBACK");}catch{discard=true;}
    client.release(discard);
  }
}

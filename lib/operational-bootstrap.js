import { ledgerTables,databaseConfig,checkLedgerRuntime } from "./database-runtime.js";
import { applyLedgerMigrations,migrationManifest } from "./ledger-migrations.js";

const identifier=/^[a-z_][a-z0-9_]{0,62}$/;
const privileges=["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER"];
function quoted(value){
 if(typeof value!=="string"||!identifier.test(value))throw Error("Unsupported database or role identifier");
 return '"'+value+'"';
}
export function bootstrapConfig(env=process.env){
 const migration=databaseConfig({...env,SPLITLEDGER_DATABASE_URL:env.SPLITLEDGER_MIGRATION_DATABASE_URL});
 const runtime=databaseConfig(env);
 if(!migration||!runtime)throw Error("Separate migration and runtime DSNs are required");
 const a=new URL(migration.connectionString),b=new URL(runtime.connectionString);
 const database=decodeURIComponent(a.pathname.slice(1)),role=decodeURIComponent(b.username);
 quoted(database);quoted(role);
 if(a.hostname!==b.hostname||(a.port||"5432")!==(b.port||"5432")||a.pathname!==b.pathname||a.username===b.username)throw Error("Credentials must target the same dedicated database with different users");
 if(env.SPLITLEDGER_BOOTSTRAP_CONFIRM_DATABASE!==database)throw Error("Explicit database confirmation is required");
 return {migration,runtime,database,role};
}
async function inspectRole(client,database,role){
 quoted(database);quoted(role);
 const actual=(await client.query("SELECT current_database() AS database,current_user AS actor")).rows[0];
 if(actual.database!==database||actual.actor===role)throw Error("Wrong database or migration role");
 const info=(await client.query(`SELECT r.rolcanlogin,r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,r.rolreplication,
  has_schema_privilege(r.oid,'public','CREATE') AS schema_create,
  has_database_privilege(r.oid,current_database(),'CREATE') AS db_create,
  EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS inherited_roles
  FROM pg_roles r WHERE r.rolname=$1`,[role])).rows[0];
 if(!info?.rolcanlogin||Object.entries(info).some(([key,value])=>key!=="rolcanlogin"&&value))throw Error("Runtime role is missing or excessively privileged");
}
async function checkGrants(client,role,allowMissing){
 const rows=(await client.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_has_role($1,c.relowner,'MEMBER') AS owns FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($2::text[]) AND c.relkind='r'",[role,Object.keys(ledgerTables)])).rows;
 if(!allowMissing&&rows.length!==Object.keys(ledgerTables).length)throw Error("Missing ledger table");
 for(const row of rows){
  if(row.owns||row.relname!=="sl_schema_migrations"&&(!row.relrowsecurity||!row.relforcerowsecurity))throw Error("Unsafe ledger ownership or schema");
  const rights=(await client.query("SELECT p,has_table_privilege($1,$2,p) AS allowed FROM unnest($3::text[]) AS t(p)",[role,"public."+row.relname,privileges])).rows;
  if(rights.some(r=>r.allowed&&!ledgerTables[row.relname].includes(r.p)||!allowMissing&&r.allowed!==ledgerTables[row.relname].includes(r.p)))throw Error("Unexpected runtime privileges; review manually");
 }
}
export async function inspectBootstrap(client,{database,role}){
 await client.query("BEGIN READ ONLY");
 try{
  await inspectRole(client,database,role);
  await checkGrants(client,role,true);
  const manifest=await migrationManifest();
  const exists=(await client.query("SELECT to_regclass('public.sl_schema_migrations') IS NOT NULL AS present")).rows[0].present;
  const history=exists?(await client.query("SELECT name,sha256 FROM public.sl_schema_migrations ORDER BY name")).rows:[];
  if(history.some((row,i)=>manifest[i]?.name!==row.name||manifest[i]?.sha256!==row.sha256))throw Error("Migration history mismatch");
  const existing=(await client.query("SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relkind='r'",[Object.keys(ledgerTables)])).rows;
  if(!exists&&existing.length)throw Error("Untracked ledger schema; manual reconciliation required");
  return {mode:"plan",status:"eligible",database,role,applied:history.length,pending:manifest.length-history.length,total:manifest.length};
 }finally{await client.query("ROLLBACK");}
}
export async function applyBootstrap(client,config){
 await inspectBootstrap(client,config);
 const {database,role}=config;
 const result=await applyLedgerMigrations(client,{beforeCommit:async tx=>{
  await inspectRole(tx,database,role);
  await checkGrants(tx,role,true);
  await tx.query("GRANT USAGE ON SCHEMA public TO "+quoted(role));
  for(const [table,rights] of Object.entries(ledgerTables)){
   if(rights.length)await tx.query("GRANT "+rights.join(",")+" ON public."+quoted(table)+" TO "+quoted(role));
  }
  await checkGrants(tx,role,false);
 }});
 return {mode:"apply",status:"schema_applied",database,role,...result};
}
export async function verifyBootstrapRuntime(pool){
 const status=await checkLedgerRuntime(pool);
 return {runtime:status,ready:status==="ready"};
}

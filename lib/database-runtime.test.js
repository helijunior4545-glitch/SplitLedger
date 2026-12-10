import test from "node:test";
import assert from "node:assert/strict";
import { databaseConfig, checkLedgerRuntime, ledgerTables } from "./database-runtime.js";
import { migrationManifest } from "./ledger-migrations.js";
test("database is explicitly opt-in",async()=>{
 assert.equal(databaseConfig({DATABASE_URL:"postgresql://admin:secret@db/db"}),null);
 assert.equal(await checkLedgerRuntime(null),"not_configured");
});
test("strict verified TLS default and explicit private-network exception",()=>{
 const url="postgresql://runtime:secret@db/splitledger";
 assert.match(databaseConfig({SPLITLEDGER_DATABASE_URL:url}).connectionString,/sslmode=verify-full/);
 assert.throws(()=>databaseConfig({SPLITLEDGER_DATABASE_URL:url+"?sslmode=disable"}));
 assert.match(databaseConfig({SPLITLEDGER_DATABASE_URL:url+"?sslmode=disable",SPLITLEDGER_ALLOW_PRIVATE_DB:"1"}).connectionString,/sslmode=disable/);
 for(const value of ["oops",url+"?sslmode=require",url+"?sslmode=verify-full&sslmode=disable",url+"?options=unsafe","postgresql://db/db"]){assert.throws(()=>databaseConfig({SPLITLEDGER_DATABASE_URL:value}));}
});
test("manifest has ordered, checksummed immutable migration inputs",async()=>{
 const entries=await migrationManifest();
 assert.equal(entries.length,10);
 assert.equal(entries[0].name,"001_payment_ledger.sql");
 for(const entry of entries){assert.match(entry.sha256,/^[a-f0-9]{64}$/);assert.doesNotMatch(entry.body,/^BEGIN;|COMMIT;\s*$/m);}
});

test("readiness checks every table and exact privilege set in three catalog reads",async()=>{
 const manifest=(await migrationManifest()).map(({name,sha256})=>({name,sha256}));
 const tables=Object.entries(ledgerTables).map(([relname,privileges])=>({relname,privileges:[...privileges],owner:false,relrowsecurity:true,relforcerowsecurity:true}));
 async function probe(rows,history=manifest){
  const queries=[];let released=false;
  const client={async query(sql,args){
   queries.push(sql);
   if(sql==="BEGIN READ ONLY"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("FROM pg_roles"))return {rows:[{rolsuper:false}]};
   if(sql.includes("FROM pg_class")){
    assert.equal(args[0].length,Object.keys(ledgerTables).length);
    assert.equal(args[1].length,7);
    return {rows};
   }
   if(sql.includes("public.sl_schema_migrations"))return {rows:history};
   assert.fail("Unexpected readiness query");
  },release(discard){assert.equal(discard,false);released=true;}};
  const status=await checkLedgerRuntime({connect:async()=>client});
  assert.equal(released,true);assert.equal(queries.at(-1),"ROLLBACK");
  return {status,reads:queries.length-2};
 }
 assert.deepEqual(await probe(tables),{status:"ready",reads:3});
 assert.equal((await probe(tables.slice(1))).status,"migration_required");
 assert.equal((await probe(tables.map((t,i)=>i? t:{...t,privileges:[...t.privileges,"DELETE"]}))).status,"unsafe_role");
 assert.equal((await probe(tables.map((t,i)=>i? t:{...t,privileges:[]}))).status,"unsafe_role");
 assert.equal((await probe(tables.map((t,i)=>i? t:{...t,relforcerowsecurity:false}))).status,"unsafe_schema");
 assert.equal((await probe(tables,manifest.slice(1))).status,"migration_required");
});

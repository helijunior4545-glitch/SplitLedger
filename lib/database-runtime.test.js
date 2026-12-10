import test from "node:test";
import assert from "node:assert/strict";
import { databaseConfig, checkLedgerRuntime } from "./database-runtime.js";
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

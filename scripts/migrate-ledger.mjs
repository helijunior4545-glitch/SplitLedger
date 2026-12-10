import pg from "pg";
import { applyLedgerMigrations } from "../lib/ledger-migrations.js";
const url=process.env.SPLITLEDGER_MIGRATION_DATABASE_URL;
if(!url){console.error("Set SPLITLEDGER_MIGRATION_DATABASE_URL in the one-shot migration environment.");process.exitCode=1;}
else {
  const client=new pg.Client({connectionString:url,connectionTimeoutMillis:5000,statement_timeout:60000});
  try{await client.connect();const result=await applyLedgerMigrations(client);console.log(JSON.stringify(result));}
  catch{console.error("Ledger migration failed. Check role privileges, schema history and connection configuration.");process.exitCode=1;}
  finally{await client.end();}
}

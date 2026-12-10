import test from "node:test";
import assert from "node:assert/strict";
import { bootstrapConfig } from "./operational-bootstrap.js";
const env={SPLITLEDGER_MIGRATION_DATABASE_URL:"postgresql://migrator:secret@db/ledger",SPLITLEDGER_DATABASE_URL:"postgresql://runtime:secret@db/ledger",SPLITLEDGER_BOOTSTRAP_CONFIRM_DATABASE:"ledger"};
test("bootstrap requires dedicated matching target and separate roles",()=>{
 const c=bootstrapConfig(env);assert.equal(c.database,"ledger");assert.equal(c.role,"runtime");
 for(const extra of [{SPLITLEDGER_BOOTSTRAP_CONFIRM_DATABASE:"other"},{SPLITLEDGER_DATABASE_URL:"postgresql://runtime:secret@other/ledger"},{SPLITLEDGER_DATABASE_URL:"postgresql://runtime:secret@db/other"},{SPLITLEDGER_DATABASE_URL:env.SPLITLEDGER_MIGRATION_DATABASE_URL},{SPLITLEDGER_DATABASE_URL:"postgresql://runtime%3Bbad:secret@db/ledger"}])assert.throws(()=>bootstrapConfig({...env,...extra}));
});

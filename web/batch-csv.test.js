import test from "node:test";
import assert from "node:assert/strict";
import {batchColumns,parseBatchCsv,spreadsheetCsv,validateBatchRows} from "./batch-csv.js";
const row={orderReference:"ORDER-001",customerReference:"CUSTOMER-42",reference:'Services, "December"',collaboratorAddress:"addr_test1example",agencyLovelace:"3000000",collaboratorLovelace:"1500000"};
test("batch CSV round trips quoted fields and exact lovelace",()=>{
 const rows=parseBatchCsv("\uFEFF"+spreadsheetCsv([batchColumns,batchColumns.map(k=>row[k])]));
 assert.deepEqual(rows,[row]);assert.equal(validateBatchRows(rows),4500000n);
});
test("batch import rejects duplicates, malformed and undersized payouts, and invalid references",()=>{
 for(const value of ["0","999999","01000000","1e6","10000000000000000"])assert.throws(()=>validateBatchRows([{...row,agencyLovelace:value}]),/Row 2/);
 assert.throws(()=>validateBatchRows([row,{...row,orderReference:" ORDER-001 "}]),/Row 3/);
 assert.throws(()=>validateBatchRows([{...row,reference:""}]),/Row 2/);
 assert.throws(()=>validateBatchRows([{...row,collaboratorAddress:"addr1wrong"}]),/Row 2/);
 assert.throws(()=>parseBatchCsv(batchColumns.join(",")+"\nORDER-001,extra"),/columns/);
 assert.throws(()=>validateBatchRows(Array.from({length:101},()=>row)),/100/);
});
test("CSV export escapes spreadsheet formulas without losing quotes",()=>{
 assert.equal(spreadsheetCsv([['=1+1','He said "hi"','safe']]),"\"'=1+1\",\"He said \"\"hi\"\"\",\"safe\"\r\n");
});

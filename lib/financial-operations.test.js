import test from "node:test";
import assert from "node:assert/strict";
import { operationFilters } from "./financial-operations.js";
test("operation query filters and page bounds are strict",()=>{
 assert.deepEqual(operationFilters(new URLSearchParams()),{filter:"all",cursor:null,limit:25});
 assert.equal(operationFilters(new URLSearchParams("filter=attention&limit=50")).limit,50);
 for(const query of ["filter=other","limit=0","limit=51","limit=1.0","cursor=bad","filter=all%27"])assert.throws(()=>operationFilters(new URLSearchParams(query)));
});

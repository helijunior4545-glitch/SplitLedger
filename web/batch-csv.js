import { validateLovelacePair } from "./invoice.js";

export const batchColumns = ["orderReference","customerReference","reference","collaboratorAddress","agencyLovelace","collaboratorLovelace"];

export function parseBatchCsv(source) {
  const records = [];
  // Match whole quoted cells (including escaped quotes and line breaks) or unquoted cells.
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/y;
  const text = source.replace(/^\uFEFF/, "");
  let row = [];
  while (cell.lastIndex < text.length) {
    const match = cell.exec(text);
    if (!match) throw new Error("Invalid CSV near row "+(records.length+1)+".");
    const [,quoted,unquoted,separator] = match;
    row.push(quoted === undefined ? unquoted.trim() : quoted.replaceAll('""','"').trim());
    if (separator !== ",") {
      if (row.some(Boolean)) records.push(row);
      row = [];
    } else if (cell.lastIndex === text.length) {
      row.push("");
      records.push(row);
    }
    if (records.length > 101) throw new Error("Import at most 100 invoice rows at a time.");
  }
  const header = records.shift();
  if (!header || header.length !== batchColumns.length || batchColumns.some(name=>!header.includes(name))) {
    throw new Error("Use the column headers from the CSV template.");
  }
  if (!records.length) throw new Error("Add at least one invoice row.");
  return records.map((fields,index)=>{
    if (fields.length !== header.length) throw new Error("Check the columns in row "+(index+2)+".");
    return Object.fromEntries(header.map((key,column)=>[key,fields[column]]));
  });
}

export function spreadsheetCsv(rows) {
  return rows.map(row=>row.map(value=>{
    const text=String(value ?? "");
    const safe=/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  }).join(",")).join("\r\n")+"\r\n";
}

// Shared basic import rules; canonical address and verified-wallet checks remain server-side.
export function validateBatchRows(rows) {
 if (!Array.isArray(rows)||!rows.length||rows.length>100) throw Error("Import between 1 and 100 invoice rows.");
 const seen=new Set();
 let total=0n;
 for(const [index,row] of rows.entries()){
  const fail=message=>{throw Error("Row "+(index+2)+": "+message);};
  const order=typeof row?.orderReference==="string"?row.orderReference.trim():"";
  if(!order||row.orderReference.length>120||/[\x00-\x1f\x7f]/.test(row.orderReference)||seen.has(order))fail("Order references must be present and unique within the file (maximum 120 characters).");
  seen.add(order);
  const customer=row.customerReference;
  if(customer!=null&&(typeof customer!=="string"||customer.length>120||/[\x00-\x1f\x7f]/.test(customer)))fail("Invalid customer reference.");
  if(typeof row.reference!=="string"||!row.reference.trim()||row.reference.trim().length>80)fail("Enter an invoice reference of up to 80 characters.");
  if(typeof row.collaboratorAddress!=="string"||!row.collaboratorAddress.startsWith("addr_test1")||row.collaboratorAddress.length>120)fail("Enter a Cardano testnet collaborator address.");
  try{total+=validateLovelacePair(row.agencyLovelace,row.collaboratorLovelace,1000000n).total;}
  catch{fail("Each payout must be at least 1 ADA, in whole lovelace, and the invoice total must not exceed the supported supply bound.");}
 }
 return total;
}

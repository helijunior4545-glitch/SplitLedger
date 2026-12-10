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

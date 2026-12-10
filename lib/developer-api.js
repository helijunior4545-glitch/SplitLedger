import { acknowledgePosting } from "./financial-postings.js";
import { withLedgerAccess,AccessDenied } from "./ledger-auth.js";
import { readOperations,readInvoiceAudit } from "./financial-operations.js";
import { PaymentError } from "./organization-payments.js";

const access=(pool,header,operation)=>withLedgerAccess(pool,header,["owner","operator","viewer"],operation);
export function createDeveloperHandler({pool,ledgerStatus,enabled,readJson}){
 return async function handleDeveloper(request,response,path){
  if(!path.startsWith("/api/v1/"))return false;
  response.setHeader("Content-Type","application/json");
  response.setHeader("Cache-Control","no-store");
  const send=(status,body)=>response.writeHead(status).end(JSON.stringify(body));
  if(!["/api/v1/operations","/api/v1/audit","/api/v1/postings"].includes(path)){send(404,{error:"Unknown endpoint."});return true;}
  const method=path==="/api/v1/postings"?"POST":"GET";
  if(request.method!==method){response.setHeader("Allow",method);send(405,{error:"Method not allowed."});return true;}
  try{
   if(!enabled||!pool||await ledgerStatus()!=="ready"){send(503,{error:"Developer API is not enabled."});return true;}
   const params=new URL(request.url,"http://localhost").searchParams,header=request.headers.authorization;
   if(method==="POST"){send(200,await acknowledgePosting(pool,header,await readJson(request)));return true;}
   const body=path.endsWith("/operations")?await readOperations(pool,header,params,access):await readInvoiceAudit(pool,header,params.get("id"),access);
   send(200,body);
  }catch(error){
   if(error instanceof AccessDenied){response.setHeader("WWW-Authenticate","Bearer");send(401,{error:"Invalid credential."});}
   else if(error instanceof PaymentError||[400,413,415].includes(error?.status))send(error.status,{error:error.message});
   else send(503,{error:"Developer API unavailable."});
  }
  return true;
 };
}

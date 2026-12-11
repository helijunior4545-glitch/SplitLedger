import { AccountInputError, loginPasswordAccount, registerPasswordAccount } from "./password-account.js";
import { importInvoiceBatch,readInvoiceBatches } from "./invoice-batches.js";
import { readWalletTreasury } from "./wallet-treasury.js";
import { WalletProofError,createWalletChallenge,confirmWalletChallenge,listVerifiedWallets,revokeVerifiedWallet } from "./wallet-ownership.js";
import { PaymentError,prepareOrganizationIssue,listOrganizationPayments,createOrganizationDraft,attachOrganizationInvoice,refreshOrganizationPayment,toPaymentAddress } from "./organization-payments.js";
import { readOperations,readInvoiceAudit } from "./financial-operations.js";
import { requeueWebhook } from "./webhook-recovery.js";
import { ReceiptError } from "./receipt.js";
import { AccessDenied } from "./ledger-auth.js";
import { requireOrigin,readSessionCookie,sessionCookie,openBrowserSession,browserIdentity,closeBrowserSession } from "./enterprise-identity.js";

export function createIdentityHandler({pool,origin,ledgerStatus,readJson,getPreprodReader}){
  let windowStart=0,attempts=0,active=0;
  return async function handleIdentity(request,response,path){
    if(!["/api/session","/api/session/login","/api/session/register","/api/session/logout","/api/wallets","/api/wallets/treasury","/api/wallets/challenge","/api/wallets/confirm","/api/wallets/revoke","/api/organization/payments","/api/organization/batches","/api/organization/batches/import","/api/organization/draft","/api/organization/attach","/api/organization/reconcile","/api/organization/operations","/api/organization/audit","/api/organization/prepare-issue","/api/organization/requeue-webhook"].includes(path))return false;
    response.setHeader("Content-Type","application/json");
    response.setHeader("Cache-Control","no-store");
    const send=(status,body)=>response.writeHead(status).end(JSON.stringify(body));
    const method=["/api/session","/api/wallets","/api/wallets/treasury","/api/organization/payments","/api/organization/batches","/api/organization/operations","/api/organization/audit"].includes(path)?"GET":"POST";
    if(request.method!==method){response.setHeader("Allow",method);send(405,{error:"Method not allowed."});return true;}
    try{
      if(!pool||!origin||await ledgerStatus()!=="ready"){send(503,{error:"Organization access is not enabled."});return true;}
      if(method==="POST")requireOrigin(origin,request.headers.origin);
      if(path==="/api/session/login"||path==="/api/session/register"){
        const now=Date.now();
        if(now-windowStart>=60000){windowStart=now;attempts=0;}
        if(attempts>=60||active>=4){response.setHeader("Retry-After","60");send(429,{error:"Too many sign-in attempts. Try again later."});return true;}
        attempts++;active++;
        try{
          const body=await readJson(request);
          const registering=path==="/api/session/register";
          const token=registering?await registerPasswordAccount(pool,body):
            Object.hasOwn(body,"accessKey")?await openBrowserSession(pool,body.accessKey):await loginPasswordAccount(pool,body);
          response.setHeader("Set-Cookie",sessionCookie(token));
          send(registering?201:200,{authenticated:true});
        }finally{active--;}
      }else{
        const token=readSessionCookie(request.headers.cookie);
        if(path==="/api/organization/operations")send(200,await readOperations(pool,token,new URL(request.url,"http://localhost").searchParams));
        else if(path==="/api/organization/audit")send(200,await readInvoiceAudit(pool,token,new URL(request.url,"http://localhost").searchParams.get("id")));
        else if(path==="/api/organization/requeue-webhook")send(200,await requeueWebhook(pool,token,await readJson(request)));
        else if(path==="/api/organization/batches")send(200,await readInvoiceBatches(pool,token,new URL(request.url,"http://localhost").searchParams.get("id")));
        else if(path==="/api/organization/batches/import")send(200,await importInvoiceBatch(pool,token,await readJson(request)));
        else if(path==="/api/organization/payments")send(200,await listOrganizationPayments(pool,token));
        else if(path==="/api/organization/draft")send(200,await createOrganizationDraft(pool,token,await readJson(request)));
        else if(path==="/api/organization/prepare-issue")send(200,await prepareOrganizationIssue(pool,token,await readJson(request)));
        else if(path==="/api/organization/attach")send(200,await attachOrganizationInvoice(pool,token,await readJson(request)));
        else if(path==="/api/organization/reconcile")send(200,await refreshOrganizationPayment(pool,token,await readJson(request)));
        else if(path==="/api/wallets")send(200,(await listVerifiedWallets(pool,token)).map(wallet=>({...wallet,address:toPaymentAddress(wallet.address_hex)})));
        else if(path==="/api/wallets/treasury"){
          const id=new URL(request.url,"http://localhost").searchParams.get("id");
          send(200,await readWalletTreasury(pool,token,id,getPreprodReader));
        }
        else if(path==="/api/wallets/challenge"){const body=await readJson(request);send(200,await createWalletChallenge(pool,token,body.addressHex,origin));}
        else if(path==="/api/wallets/confirm")send(200,await confirmWalletChallenge(pool,token,await readJson(request)));
        else if(path==="/api/wallets/revoke"){const body=await readJson(request);send(200,await revokeVerifiedWallet(pool,token,body.id));}
        else if(path==="/api/session/logout"){
          await closeBrowserSession(pool,token);
          response.setHeader("Set-Cookie",sessionCookie(null));
          send(200,{authenticated:false});
        }else send(200,await browserIdentity(pool,token));
      }
    }catch(error){
      if(error instanceof AccessDenied){
        if(path==="/api/session/logout"&&request.headers.origin===origin){
          response.setHeader("Set-Cookie",sessionCookie(null));send(200,{authenticated:false});
        }else send(401,{error:"Invalid or expired organization access."});
      }else if(error instanceof AccountInputError)send(400,{error:error.message});
      else if(error instanceof WalletProofError||error instanceof PaymentError||error instanceof ReceiptError)send(error.status,{error:error.message});
      else if([400,413,415].includes(error?.status))send(error.status,{error:"Invalid request."});
      else send(503,{error:"Organization service unavailable."});
    }
    return true;
  };
}

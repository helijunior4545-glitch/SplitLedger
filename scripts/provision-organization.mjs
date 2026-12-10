import pg from "pg";
import { provisionOrganization } from "../lib/enterprise-identity.js";
const url=process.env.SPLITLEDGER_MIGRATION_DATABASE_URL;
const name=process.env.SPLITLEDGER_ORGANIZATION_NAME;
const subject=process.env.SPLITLEDGER_OWNER_SUBJECT;
if(!url||!name||!subject){console.error("Provide migration database URL, organization name and owner subject.");process.exitCode=1;}
else{
 const client=new pg.Client({connectionString:url,connectionTimeoutMillis:5000,statement_timeout:15000});
 try{
  await client.connect();
  const result=await provisionOrganization(client,name,subject);
  // This is a credential delivery channel: run interactively in a private terminal, never CI logs.
  console.log(JSON.stringify(result));
 }catch{console.error("Organization provisioning failed.");process.exitCode=1;}
 finally{await client.end();}
}

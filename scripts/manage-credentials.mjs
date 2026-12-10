import pg from "pg";
import { bootstrapConfig } from "../lib/operational-bootstrap.js";
import { credentialCommand,manageCredential } from "../lib/credential-admin.js";
let client;
try{
 const command=credentialCommand(process.env,process.argv.slice(2)),config=bootstrapConfig();
 client=new pg.Client({...config.migration,statement_timeout:15000,query_timeout:20000});
 await client.connect();
 const identity=(await client.query("SELECT current_database() AS database,current_user AS role")).rows[0];
 if(identity.database!==config.database||identity.role===config.role)throw Error("Wrong administrative identity");
 const result=await manageCredential(client,command);
 // Issue output contains a new secret: use a protected private terminal only.
 console.log(JSON.stringify(result,null,2));
}catch{console.error("Credential administration refused or failed. Check the confirmed database and tenant, existing member, role and credential ID. No secrets printed.");process.exitCode=1;}
finally{await client?.end();}

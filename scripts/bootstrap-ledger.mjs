import pg from "pg";
import { bootstrapConfig,inspectBootstrap,applyBootstrap,verifyBootstrapRuntime } from "../lib/operational-bootstrap.js";

let migration,pool;
try{
 const args=process.argv.slice(2);
 if(args.length>1||args.length===1&&args[0]!=="--apply")throw Error("Use no arguments for plan or --apply for changes");
 const config=bootstrapConfig();
 migration=new pg.Client({...config.migration,statement_timeout:60000,query_timeout:65000});
 pool=new pg.Pool(config.runtime);
 pool.on("error",()=>console.error("Runtime connection unavailable"));
 await migration.connect();
 // Verify actual runtime login before making any schema changes.
 const identity=(await pool.query("SELECT current_database() AS database,current_user AS role")).rows[0];
 if(identity.database!==config.database||identity.role!==config.role)throw Error("Unexpected runtime identity");
 const result=args.length?await applyBootstrap(migration,config):await inspectBootstrap(migration,config);
 const runtime=await verifyBootstrapRuntime(pool).catch(()=>({runtime:"not_ready",ready:false}));
 console.log(JSON.stringify({...result,...runtime}));
 if(args.length&&!runtime.ready)process.exitCode=1;
}catch{
 console.error("Bootstrap refused or failed. Check dedicated database, explicit confirmation, separate credentials, role privileges and migration history. No secrets are printed.");
 process.exitCode=1;
}finally{
 await pool?.end();await migration?.end();
}

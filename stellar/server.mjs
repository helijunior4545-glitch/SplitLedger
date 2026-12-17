import {createServer} from 'node:http';
import {getRequestListener} from '@hono/node-server';
import {createApp} from './src/app.ts';
import {loadConfig} from './src/config/env.ts';
import {openWorkflow} from './src/services/workflow.ts';

const config=loadConfig(process.env);
const workflow=await openWorkflow(config);
export function createHttpServer(service,options={}){
 const app=createApp(service,{rateLimit:config.SPLITLEDGER_RATE_LIMIT,metrics:config.SPLITLEDGER_METRICS_ENABLED,logs:config.SPLITLEDGER_REQUEST_LOGS,...options});
 return createServer({requestTimeout:30000,headersTimeout:10000},getRequestListener(app.fetch));
}
export const server=createHttpServer(workflow);
if(process.argv[1]&&new URL('file://'+process.argv[1]).href===import.meta.url)server.listen(config.PORT,'0.0.0.0');

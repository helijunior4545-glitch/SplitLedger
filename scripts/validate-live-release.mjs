import { validateLiveRelease,validatePreflight } from "../lib/live-release-validation.js";
const args=process.argv.slice(2);
if(args.length>1||args.length===1&&args[0]!=="--preflight"){console.error("Use no arguments for settlement verification or --preflight for deployment checks.");process.exit(2);}
const report=args.length?await validatePreflight():await validateLiveRelease();
console.log(JSON.stringify(report,null,2));
if(report.status!=="passed")process.exitCode=1;

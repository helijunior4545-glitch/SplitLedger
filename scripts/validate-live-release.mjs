import { validateLiveRelease } from "../lib/live-release-validation.js";
const report=await validateLiveRelease();
console.log(JSON.stringify(report,null,2));
if(report.status!=="passed")process.exitCode=1;

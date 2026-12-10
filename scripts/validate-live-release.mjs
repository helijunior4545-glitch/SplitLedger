import { validateLiveRelease, validatePreflight } from "../lib/live-release-validation.js";

const args = process.argv.slice(2);
if (args.length > 1 || args.length === 1 && !["--preflight", "--pilot"].includes(args[0])) {
  console.error("Use no arguments for settlement, --preflight for deployment checks, or --pilot for settlement through recovered accounting delivery.");
  process.exit(2);
}
const report = args[0] === "--preflight"
  ? await validatePreflight()
  : await validateLiveRelease(process.env, fetch, { pilot: args[0] === "--pilot" });
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;

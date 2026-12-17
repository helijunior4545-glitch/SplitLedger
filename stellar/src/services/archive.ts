import { loadArchive, loadDualArchive } from "../../testnet.mjs";
const historical = await loadArchive().catch(() => null);
const dual = await loadDualArchive().catch(() => null);
export const archives = { historical, dual };

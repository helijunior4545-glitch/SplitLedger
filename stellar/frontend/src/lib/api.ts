export type Role = "owner" | "requester" | "reviewer" | "viewer";
export type Organization = { id: string; name: string; role: Role };
export type Account = { id: string; wallet: string };
export type Session = { access: string; expiresAt: string; account: Account };
export type Identity = { account: Account; organizations: Organization[] };
export type Challenge = {
  challengeId: string;
  address: string;
  message: string;
  expiresAt: string;
};
export type Workspace = {
  id: string;
  expires_at: string;
  revision: string;
  mode: "simulation" | "testnet";
};
export type Payment = {
  reference: string;
  recipient: string;
  asset: string;
  amount: string;
};
export type Preview = {
  decision: "eligible" | "review_required" | "blocked";
  remainingBalance: string;
  evidenceDigest: string;
  rules: { id: string; label: string; pass: boolean }[];
  intent: Payment;
};
export type RequestRecord = {
  id: string;
  version: number;
  status: string;
  preview: Preview;
  createdAt: string;
  chain?: { state: string; transactionHash?: string; ledger?: number };
  events: {
    sequence: number;
    action: string;
    actorRole: string;
    timestamp: string;
    digest: string;
  }[];
};
export type Snapshot = {
  organizationId: string;
  memberRole: Role;
  workspace: {
    identity: { workspaceId: string; role: Role };
    mode: "simulation" | "testnet";
    availableBalance: string;
    initialBalance: string;
    requests: RequestRecord[];
    expiresAt: string;
    executionEnabled: boolean;
  };
};
export type Member = Account & { role: Role; active: boolean };
export type Audit = {
  id: string;
  actor_id: string;
  action: string;
  target_id: string | null;
  workspace_id: string | null;
  created_at: string;
};
export type Invite = {
  code: string;
  expiresAt: string;
  wallet: string;
  role: Exclude<Role, "owner">;
};
export class ApiFailure extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export async function api<T>(
  path: string,
  access?: string,
  body?: unknown,
  method?: "POST",
): Promise<T> {
  if (!path.startsWith("/api/") || path.includes("..") || path.includes("\\"))
    throw Error("Invalid API path.");
  const headers: Record<string, string> = {};
  if (access) headers.Authorization = "Bearer " + access;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
  });
  const result: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      result &&
      typeof result === "object" &&
      "error" in result &&
      typeof result.error === "string"
        ? result.error
        : "Request unavailable.";
    throw new ApiFailure(res.status, message);
  }
  if (result === null) throw Error("Invalid server response.");
  return result as T;
}
export const scope = (org: string) =>
  "/api/iam/organizations/" + encodeURIComponent(org);
export const workspacePath = (org: string, id: string) =>
  scope(org) + "/workspaces/" + encodeURIComponent(id);
export const label = (v: string) => v.replaceAll("_", " ");
export const short = (v: string) =>
  v.length > 20 ? v.slice(0, 8) + "…" + v.slice(-6) : v;
export function money(v: string) {
  const [whole, decimal] = v.split(".");
  const fraction = decimal?.replace(/0+$/, "");
  return (
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction ? "." + fraction : "")
  );
}
export const date = (v: string) =>
  new Date(v).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

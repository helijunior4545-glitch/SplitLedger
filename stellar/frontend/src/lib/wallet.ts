const TESTNET = "Test SDF Network ; September 2015";
type Result = {
  error?: unknown;
  address?: string;
  isConnected?: boolean;
  networkPassphrase?: string;
  signerAddress?: string;
  signedMessage?: string;
};
interface Wallet {
  isConnected(): Promise<Result>;
  getNetworkDetails(): Promise<Result>;
  requestAccess(): Promise<Result>;
  signMessage(
    message: string,
    opts: { address: string; networkPassphrase: string },
  ): Promise<Result>;
}
function wallet(): Wallet {
  const value = (window as Window & { freighterApi?: Wallet }).freighterApi;
  if (!value)
    throw Error(
      "Install or unlock Varial/Freighter, or use an external SEP-53 signer.",
    );
  return value;
}
function checked(res: Result): Result {
  if (!res || res.error) throw Error("Wallet request failed or was declined.");
  return res;
}
export async function connect(): Promise<string> {
  const w = wallet();
  if (!checked(await w.isConnected()).isConnected)
    throw Error("Install or unlock your Stellar wallet.");
  if (checked(await w.getNetworkDetails()).networkPassphrase !== TESTNET)
    throw Error("Select Stellar Testnet in your wallet.");
  const address = checked(await w.requestAccess()).address;
  if (!address || !/^G[A-Z2-7]{55}$/.test(address))
    throw Error("Wallet did not provide a Stellar address.");
  return address;
}
export async function sign(address: string, message: string): Promise<string> {
  if ((await connect()) !== address)
    throw Error("Select the original wallet account.");
  const result = checked(
    await wallet().signMessage(message, {
      address,
      networkPassphrase: TESTNET,
    }),
  );
  if (result.signerAddress !== address || !result.signedMessage)
    throw Error("Wallet returned an unexpected signer.");
  return result.signedMessage;
}

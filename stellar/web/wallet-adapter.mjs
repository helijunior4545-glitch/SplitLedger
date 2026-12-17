const TESTNET='Test SDF Network ; September 2015';
function check(result){if(!result||result.error)throw new Error('Wallet request failed or was declined.');return result;}
async function checkNetwork(wallet){
  if(check(await wallet.getNetworkDetails()).networkPassphrase!==TESTNET)throw new Error('Select Stellar Testnet in your Varial/Freighter wallet.');
}
export async function connectWallet(wallet){
  if(!wallet||!check(await wallet.isConnected()).isConnected)throw new Error('Install or unlock a compatible Varial/Freighter wallet.');
  await checkNetwork(wallet);
  const {address}=check(await wallet.requestAccess());
  if(typeof address!=='string'||!/^G[A-Z2-7]{55}$/.test(address))throw new Error('Wallet did not provide a Stellar address.');
  await checkNetwork(wallet);return address;
}
export async function signWalletMessage(wallet,address,message){
  if(await connectWallet(wallet)!==address)throw new Error('Select the wallet bound to this role.');
  const result=check(await wallet.signMessage(message,{address,networkPassphrase:TESTNET}));
  if(result.signerAddress!==address||typeof result.signedMessage!=='string')throw new Error('Unexpected wallet signer or signature.');
  await checkNetwork(wallet);return result.signedMessage;
}
export async function signGuardAuthorization(wallet,address,preimage){
  if(await connectWallet(wallet)!==address)throw new Error('Select the configured reviewer wallet.');
  const result=check(await wallet.signAuthEntry(preimage,{address,networkPassphrase:TESTNET}));
  if(result.signerAddress!==address||typeof result.signedAuthEntry!=='string')throw new Error('Unexpected authorization signer.');
  await checkNetwork(wallet);return result.signedAuthEntry;
}
export async function signGuardTransaction(wallet,address,unsignedXdr){
  if(await connectWallet(wallet)!==address)throw new Error('Select the configured treasury wallet.');
  const result=check(await wallet.signTransaction(unsignedXdr,{address,networkPassphrase:TESTNET}));
  if(result.signerAddress!==address||typeof result.signedTxXdr!=='string')throw new Error('Unexpected transaction signer.');
  await checkNetwork(wallet);return result.signedTxXdr;
}

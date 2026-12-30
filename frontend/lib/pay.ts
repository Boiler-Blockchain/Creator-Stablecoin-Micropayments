import { createWalletClient, custom, erc20Abi, parseUnits } from "viem";
import { baseSepolia } from "viem/chains";
import { supabase } from "./supabase";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

function wallet() {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error("Install MetaMask to pay.");
  return createWalletClient({ chain: baseSepolia, transport: custom(eth) });
}

export async function connectWallet() {
  const [address] = await wallet().requestAddresses();
  return address;
}

type Target = { kind: "purchase"; postId: number } | { kind: "tip"; creatorHandle: string; note?: string };

export async function pay(to: `0x${string}`, amount: number, target: Target) {
  const account = await connectWallet();
  const w = wallet();
  await w.switchChain({ id: baseSepolia.id });
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Log in first.");

  const txHash = await w.writeContract({
    account, address: USDC, abi: erc20Abi, functionName: "transfer",
    args: [to, parseUnits(String(amount), 6)],
  });
  const signature = await w.signMessage({ account, message: `Claim ${txHash.toLowerCase()} for ${data.session.user.id}` });
  const res = await fetch("/api/pay", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${data.session.access_token}` },
    body: JSON.stringify({ ...target, txHash, address: account, signature }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

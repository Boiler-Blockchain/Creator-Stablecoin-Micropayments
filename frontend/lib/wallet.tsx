"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Purchase } from "./types";
import { createPublicClient, erc20Abi, formatUnits, http } from "viem";
import { baseSepolia } from "viem/chains";
import { supabase } from "./supabase";
import { connectWallet, pay } from "./pay";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

type WalletContextValue = {
  address: string | null;
  balance: number;
  connecting: boolean;
  purchases: Purchase[];
  received: Purchase[]; // payments to you as a creator
  library: number[]; // item ids the user owns (bought or saved free)
  connect: () => Promise<void>;
  disconnect: () => void;
  purchase: (itemId: number, amount: number) => Promise<Purchase>;
  tip: (creatorHandle: string, amount: number, note?: string) => Promise<Purchase>;
  saveFree: (itemId: number) => void;
  owns: (itemId: number) => boolean;
};

const WalletContext = createContext<WalletContextValue | null>(null);

const chain = createPublicClient({ chain: baseSepolia, transport: http() });

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [balance, setBalance] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [received, setReceived] = useState<Purchase[]>([]);
  const [library, setLibrary] = useState<number[]>([]);

  const refresh = useCallback(async () => {
    const uid = (await supabase.auth.getSession()).data.session?.user.id;
    const { data: rows } = uid ? await supabase.from("purchases").select("*, profiles!purchases_creator_id_fkey(username)").order("created_at", { ascending: false }) : { data: [] };
    const { data: saved } = uid ? await supabase.from("saved").select("post_id") : { data: [] };
    const map = (r: any): Purchase => ({
      id: r.id, kind: r.kind, itemId: r.post_id ?? 0, creatorHandle: r.profiles?.username, note: r.note ?? undefined,
      amount: Number(r.amount), txHash: r.tx_hash, status: r.status, createdAt: r.created_at,
    });
    const mine = (rows ?? []).filter((r: any) => r.buyer_id === uid);
    setPurchases(mine.map(map));
    setReceived((rows ?? []).filter((r: any) => r.creator_id === uid).map(map));
    setLibrary([...mine.filter((r: any) => r.kind === "purchase").map((r: any) => r.post_id), ...(saved ?? []).map((r: any) => r.post_id)]);
  }, []);

  const loadBalance = useCallback(async (a: string) => {
    const raw = await chain.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a as `0x${string}`] });
    setBalance(Number(formatUnits(raw, 6)));
  }, []);

  useEffect(() => {
    refresh();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") setAddress(null);
      setTimeout(refresh, 0);
    });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  const connect = useCallback(async () => {
    setConnecting(true);
    try {
      const a = await connectWallet();
      const uid = (await supabase.auth.getSession()).data.session?.user.id;
      if (uid) {
        const { error } = await supabase.from("profiles").update({ wallet_address: a }).eq("id", uid);
        if (error) throw new Error("That wallet is already linked to another account.");
      }
      setAddress(a);
      await loadBalance(a);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "Couldn't connect the wallet.");
    } finally {
      setConnecting(false);
    }
  }, [loadBalance]);

  const disconnect = useCallback(() => setAddress(null), []);

  const send = useCallback(async (column: "id" | "username", value: string, amount: number, target: Parameters<typeof pay>[2]) => {
    const { data } = await supabase.from("profiles").select("wallet_address").eq(column, value).single();
    if (!data?.wallet_address) throw new Error("This creator hasn't connected a wallet yet.");
    if (amount > balance) throw new Error("Not enough USDC in this wallet.");
    const r = await pay(data.wallet_address, amount, target);
    await refresh();
    if (address) await loadBalance(address);
    window.dispatchEvent(new Event("data-changed"));
    return { id: r.id, itemId: r.post_id ?? 0, amount: Number(r.amount), txHash: r.tx_hash, status: r.status, createdAt: r.created_at } as Purchase;
  }, [address, balance, refresh, loadBalance]);

  const purchase = useCallback(async (itemId: number, amount: number) => {
    const { data } = await supabase.from("posts").select("creator_id").eq("id", itemId).single();
    if (!data) throw new Error("Post not found.");
    return send("id", data.creator_id, amount, { kind: "purchase", postId: itemId });
  }, [send]);

  const tip = useCallback((creatorHandle: string, amount: number, note?: string) =>
    send("username", creatorHandle, amount, { kind: "tip", creatorHandle, note }), [send]);

  const saveFree = useCallback(async (itemId: number) => {
    const { error } = await supabase.from("saved").insert({ post_id: itemId });
    if (error && error.code !== "23505") window.alert("Log in to save posts.");
    await refresh();
  }, [refresh]);

  const owns = useCallback((itemId: number) => library.includes(itemId), [library]);

  return (
    <WalletContext.Provider
      value={{
        address,
        balance,
        connecting,
        purchases,
        received,
        library,
        connect,
        disconnect,
        purchase,
        tip,
        saveFree,
        owns,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}

export function shortAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

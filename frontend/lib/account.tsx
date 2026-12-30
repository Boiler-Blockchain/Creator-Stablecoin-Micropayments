"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Account, Role } from "./types";
import { supabase } from "./supabase";
import { uploadImage } from "./upload";

type SignUpInput = { name: string; email: string; password: string; role: Role; handle?: string; socialLink?: string };
type Patch = Pick<Account, "name"> & Partial<Pick<Account, "bio" | "avatar" | "socialLink">>;

type Ctx = {
  user: Account | null;
  ready: boolean;
  viewAsBuyer: boolean;
  setViewAsBuyer: (v: boolean) => void;
  signUp: (input: SignUpInput) => Promise<void>;
  logIn: (email: string, password: string) => Promise<Account>;
  logOut: () => void;
  findCreator: (handle: string) => Account | null;
  updateProfile: (patch: Patch) => Promise<void>;
};

const AccountContext = createContext<Ctx | null>(null);

export function makeHandle(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20);
}

function toAccount(p: any, email = ""): Account {
  return {
    id: p.id, email,
    name: p.display_name ?? "", handle: p.username ?? "",
    role: p.is_creator ? "creator" : "buyer",
    socialLink: p.social_link ?? undefined, bio: p.bio ?? undefined, avatar: p.avatar_url ?? undefined,
    verified: p.is_verified_creator, emailVerified: true, createdAt: p.created_at,
  };
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Account | null>(null);
  const [creators, setCreators] = useState<Account[]>([]);
  const [ready, setReady] = useState(false);
  const [viewAsBuyer, setViewAsBuyer] = useState(false);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const u = data.session?.user;
    const { data: rows } = await supabase.from("profiles").select("*").eq("is_creator", true);
    setCreators((rows ?? []).map((p) => toAccount(p)));
    let me: Account | null = null;
    if (u) {
      const { data: p } = await supabase.from("profiles").select("*").eq("id", u.id).single();
      if (p) me = toAccount(p, u.email);
    }
    setUser(me);
    setReady(true);
    return me;
  }, []);

  useEffect(() => {
    refresh();
    // setTimeout: Supabase can deadlock if queried directly inside this callback.
    const { data } = supabase.auth.onAuthStateChange(() => { setTimeout(refresh, 0); });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  const signUp = useCallback(async ({ name, email, password, role, handle, socialLink }: SignUpInput) => {
    const h = makeHandle(handle || name);
    if (role === "creator") {
      if (h.length < 3) throw new Error("Pick a username with at least 3 letters or numbers.");
      const { data } = await supabase.from("profiles").select("id").eq("username", h).maybeSingle();
      if (data) throw new Error("That username is taken. Try another one.");
    }
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(), password,
      options: { data: { name: name.trim(), role, handle: h, social_link: socialLink?.trim() || null } },
    });
    if (error) throw error;
    if (!data.session) throw new Error("Check your email to confirm your account, then log in.");
    await refresh();
  }, [refresh]);

  const logIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw error;
    const me = await refresh();
    if (!me) throw new Error("Your profile is missing.");
    setViewAsBuyer(false);
    return me;
  }, [refresh]);

  const logOut = useCallback(() => { setViewAsBuyer(false); supabase.auth.signOut(); }, []);

  const findCreator = useCallback((h: string) => creators.find((c) => c.handle === h) ?? null, [creators]);

  const updateProfile = useCallback(async (patch: Patch) => {
    if (!user) return;
    const avatar = patch.avatar ? await uploadImage(patch.avatar, user.id) : null;
    const { error } = await supabase.from("profiles").update({
      display_name: patch.name.trim(), bio: patch.bio?.trim() || null,
      social_link: patch.socialLink?.trim() || null, avatar_url: avatar,
    }).eq("id", user.id);
    if (error) throw error;
    await refresh();
    window.dispatchEvent(new Event("data-changed"));
  }, [user, refresh]);

  return (
    <AccountContext.Provider value={{ user, ready, viewAsBuyer: user?.role === "creator" && viewAsBuyer, setViewAsBuyer, signUp, logIn, logOut, findCreator, updateProfile }}>
      {children}
    </AccountContext.Provider>
  );
}

export function useIsMine(item: { creatorHandle: string } | null) {
  const { user, viewAsBuyer } = useAccount();
  return Boolean(item && user && !viewAsBuyer && user.role === "creator" && item.creatorHandle === user.handle);
}

export function useAccount() {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error("useAccount must be used inside <AccountProvider>");
  return ctx;
}

import { createClient } from "@supabase/supabase-js";
import { createPublicClient, erc20Abi, formatUnits, http, parseEventLogs, verifyMessage } from "viem";
import { baseSepolia } from "viem/chains";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // Base Sepolia test USDC

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!);
  const token = req.headers.get("authorization")?.replace("Bearer ", "");
  const { data: auth } = await db.auth.getUser(token ?? "");
  if (!token || !auth.user) return fail("Log in first.", 401);

  const { txHash, address, signature, kind, postId, creatorHandle, note } = await req.json();
  const hash = String(txHash).toLowerCase() as `0x${string}`;

  // Proves the caller controls the paying wallet, so nobody can claim someone else's payment.
  const signed = await verifyMessage({ address, signature, message: `Claim ${hash} for ${auth.user.id}` }).catch(() => false);
  if (!signed) return fail("Wallet signature didn't match.");

  let creatorId: string;
  let price = 0;
  if (kind === "purchase") {
    const { data: post } = await db.from("posts").select("creator_id, price").eq("id", postId).single();
    if (!post || !(Number(post.price) > 0)) return fail("That post isn't for sale.");
    creatorId = post.creator_id;
    price = Number(post.price);
  } else if (kind === "tip") {
    const { data: c } = await db.from("profiles").select("id").eq("username", creatorHandle).single();
    if (!c) return fail("Creator not found.");
    creatorId = c.id;
  } else return fail("Unknown payment type.");

  const { data: creator } = await db.from("profiles").select("wallet_address").eq("id", creatorId).single();
  if (!creator?.wallet_address) return fail("This creator has no wallet yet.");

  const chain = createPublicClient({ chain: baseSepolia, transport: http() });
  const receipt = await chain.waitForTransactionReceipt({ hash, timeout: 45_000 }).catch(() => null);
  if (!receipt) return fail("Still pending. Try again shortly.", 408);
  if (receipt.status !== "success") return fail("The transaction failed.");

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const transfer = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).find(
    (l) => same(l.address, USDC) && same(l.args.from, address) && same(l.args.to, creator.wallet_address)
  );
  const paid = transfer ? Number(formatUnits(transfer.args.value, 6)) : 0;
  if (!paid || paid < price) return fail("No matching USDC payment in that transaction.");

  const { data, error } = await db.from("purchases").insert({
    buyer_id: auth.user.id, creator_id: creatorId, kind, amount: paid, tx_hash: hash,
    post_id: kind === "purchase" ? postId : null,
    note: note?.slice(0, 200) || null,
  }).select().single();
  if (error) return fail(error.code === "23505" ? "That payment was already used." : "Could not save.", 409);
  return Response.json(data);
}

// supabase/functions/send-pickup-ready/index.ts
//
// Sends the "your pickup order is READY" email from the owner's Gmail, in the
// name of the restaurant (looked up from the signed-in branch device).
// Called by the app (PickupController.setPickupStatus) with ONLY an { orderId },
// under the signed-in branch device's session (supabase-js sends its token).
//
// SECURITY MODEL
//   The caller is NEVER trusted with the recipient address or email content.
//   The caller must be a signed-in branch device, and the order must be a pickup
//   of that branch with pickup_status = 'ready'. claim_pickup_ready_email()
//   (migration 0081), called with the caller's own Authorization header, checks
//   that and sets ready_email_sent_at in one UPDATE ... WHERE it IS NULL, so each
//   order is emailed at most once; the recipient, name and bill number come from
//   that row. Only if the send itself fails is the claim released (service role),
//   so the next Mark Ready can retry.
//   The restaurant name is read before the claim, so a failed lookup cannot use up
//   the one email; without a name the wording is neutral.
//   Every interpolated value is HTML-escaped (message.ts). CORS is restricted to the app
//   origins, and a small in-memory rate limit blunts bursts.
//
// SETUP (one time; until both Gmail secrets are set, no email is sent):
//   1. On your own Gmail account enable 2-Step Verification, then create an
//      App Password (Google Account → Security → App passwords).
//   2. supabase secrets set GMAIL_USER="your-own-address@gmail.com" GMAIL_APP_PASSWORD="the-16-char-app-password"
//      (optional) supabase secrets set APP_ALLOWED_ORIGINS="https://amralwaeli.github.io,capacitor://localhost,http://localhost:5173"
//   3. supabase functions deploy send-pickup-ready
//
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are injected automatically.

import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { buildReadyMessage } from "./message.ts";

// Origins allowed to call this function (comma-separated via APP_ALLOWED_ORIGINS).
// Defaults cover the deployed site, the Capacitor APK, and local dev.
const ALLOWED_ORIGINS = (Deno.env.get("APP_ALLOWED_ORIGINS") ??
  "https://amralwaeli.github.io,capacitor://localhost,http://localhost,http://localhost:5173")
  .split(",").map((o) => o.trim()).filter(Boolean);

// Best-effort in-memory rate limit (resets on cold start). Durable rate limiting
// belongs at the gateway / a later hardening phase.
const RATE_LIMIT = 20;          // sends
const RATE_WINDOW_MS = 60_000;  // per minute, per client IP
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT;
}

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (rateLimited(ip)) return json({ error: "Too many requests" }, 429);

  try {
    const body = await req.json().catch(() => ({}));
    const orderId = body?.orderId;
    if (!orderId || typeof orderId !== "string") return json({ error: "Missing orderId" }, 400);

    const gmailUser = Deno.env.get("GMAIL_USER");
    const password = Deno.env.get("GMAIL_APP_PASSWORD");
    if (!gmailUser || !password) return json({ success: true, skipped: "email is not configured" });

    // Act as the caller: a signed-in branch device, limited to its own branch.
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in required" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    // The branch's own business name. A failed lookup leaves it empty and the email still goes out.
    const { data: branchId } = await supabase.rpc("current_device_branch");
    const { data: profile } = await supabase.rpc("branch_profile", { p_branch_id: branchId });

    // Claim the email once: only a ready pickup of this device's branch that was never emailed.
    // Resolve the recipient SERVER-SIDE from the order — never from the caller.
    const { data: order, error } = await supabase.rpc("claim_pickup_ready_email", { p_order_id: orderId });
    if (error) return json({ error: "Not allowed" }, 403);
    if (!order) return json({ success: true, skipped: "not ready, not found or already emailed" });
    if (!order.customer_email) return json({ success: true, skipped: "no email on order" });

    const to = String(order.customer_email);
    const { fromName, subject, content, html } = buildReadyMessage(profile?.business_name, order);

    const client = new SMTPClient({
      connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: gmailUser, password } },
      // Set here because denomailer breaks a long non-ASCII name passed in `from`.
      client: { preprocessors: [(mail) => { mail.from.name = fromName; return mail; }] },
    });
    try {
      await client.send({
        from: gmailUser,
        to,
        subject,
        content,
        html,
      });
    } catch (sendErr) {
      // Not sent: release the claim so the next Mark Ready can retry.
      await createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!)
        .from("orders").update({ ready_email_sent_at: null }).eq("id", orderId);
      throw sendErr;
    } finally {
      await client.close().catch(() => {});
    }

    return json({ success: true });
  } catch (e) {
    console.error("[send-pickup-ready]", e);
    return json({ error: "Failed to send email" }, 500);
  }
});

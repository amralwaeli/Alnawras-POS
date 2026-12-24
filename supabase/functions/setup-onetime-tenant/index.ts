// setup-onetime-tenant — called by the super-admin panel to set up a ONE-TIME customer
// on the customer's own Supabase project, end to end:
//   1. checks the caller is the super-admin;
//   2. with a Supabase access token for the customer's project (used once, never stored):
//      reads the project's keys, runs every SmartPos migration it doesn't have yet,
//      and turns off public sign-ups;
//   3. creates the restaurant, its branch and the branch sign-in (temporary password);
//   4. signs a licence for that one project with LICENSE_PRIVATE_KEY and stores it there;
//   5. records the customer in onetime_tenants, so devices find the server by email.
// Safe to run again for the same project: finished steps are skipped, and the sign-in of a
// registered customer is never changed.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { MIGRATIONS } from "./migrations.ts";

const ALLOWED_ORIGINS = (Deno.env.get("APP_ALLOWED_ORIGINS") ??
  "https://amralwaeli.github.io,capacitor://localhost,http://localhost,http://localhost:5173,http://localhost:4173")
  .split(",").map((o) => o.trim()).filter(Boolean);

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

function tempPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  let s = "";
  for (const n of buf) s += chars[n % chars.length];
  return s + "@7";
}
const uid = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  const mainUrl = Deno.env.get("SUPABASE_URL")!;
  const caller = createClient(mainUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: isSA, error: saErr } = await caller.rpc("is_current_user_super_admin");
  if (saErr || isSA !== true) return json({ success: false, error: "Not authorized" }, 403);

  let step = "reading the request";
  try {
    const body = await req.json().catch(() => ({}));
    const tenantName = String(body?.tenantName ?? "").trim();
    const email = String(body?.email ?? "").trim().toLowerCase();
    const projectUrl = String(body?.projectUrl ?? "").trim().replace(/\/+$/, "");
    const token = String(body?.accessToken ?? "").trim();
    const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(projectUrl)?.[1];
    if (!tenantName) return json({ success: false, error: "Restaurant name is required" }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ success: false, error: "A valid branch email is required" }, 400);
    if (!ref) return json({ success: false, error: "Project URL must look like https://<project-id>.supabase.co" }, 400);
    if (projectUrl === mainUrl) return json({ success: false, error: "That is the main SmartPos project" }, 400);
    if (token.length < 20) return json({ success: false, error: "A Supabase access token is required" }, 400);
    const privateKey = Deno.env.get("LICENSE_PRIVATE_KEY");
    if (!privateKey) return json({ success: false, error: "Licence key is not configured on the server" }, 500);

    const main = createClient(mainUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    step = "checking the register";
    const [{ data: byEmail, error: eErr }, { data: byRef, error: fErr }] = await Promise.all([
      main.from("onetime_tenants").select("project_ref, email").eq("email", email),
      main.from("onetime_tenants").select("project_ref, email").eq("project_ref", ref),
    ]);
    // An unread register must not look like a new customer: that would reset a live password.
    if (eErr || fErr) throw new Error((eErr ?? fErr)!.message);
    const existing = [...(byEmail ?? []), ...(byRef ?? [])].filter((r, i, all) => all.findIndex((x) => x.project_ref === r.project_ref) === i);
    const sameCustomer = existing?.length === 1 && existing[0].email === email && existing[0].project_ref === ref;
    if (existing?.length && !sameCustomer) {
      return json({ success: false, error: "That email or project is already registered to another one-time customer" }, 400);
    }

    // Supabase Management API, with the customer project's access token.
    const mgmt = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`https://api.supabase.com/v1${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : null;
    };
    const sql = (query: string) => mgmt(`/projects/${ref}/database/query`, { method: "POST", body: JSON.stringify({ query }) });

    step = "reading the project's keys (is the access token for an account that can manage this project?)";
    const keys: { name: string; api_key: string }[] = await mgmt(`/projects/${ref}/api-keys`);
    const anonKey = keys.find((k) => k.name === "anon")?.api_key;
    const serviceKey = keys.find((k) => k.name === "service_role")?.api_key;
    if (!anonKey || !serviceKey) throw new Error("the project's anon / service_role keys were not found");

    step = "preparing the database";
    await sql(`CREATE SCHEMA IF NOT EXISTS smartpos_admin;
      REVOKE ALL ON SCHEMA smartpos_admin FROM PUBLIC, anon, authenticated;
      CREATE TABLE IF NOT EXISTS smartpos_admin.migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now());`);
    const doneRows: { name: string }[] = await sql("SELECT name FROM smartpos_admin.migrations");
    const done = new Set((doneRows ?? []).map((r) => r.name));
    // New Supabase projects no longer let the API roles use new tables; the migrations rely on that
    // default. First run only: 0032 takes it away from anon again.
    if (!done.size) {
      await sql(["TABLES", "SEQUENCES", "FUNCTIONS"].map((kind) =>
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${kind} TO anon, authenticated, service_role;`).join("\n"));
    }
    let applied = 0;
    for (const m of MIGRATIONS) {
      if (done.has(m.name)) continue;
      step = `setting up the database (${m.name})`;
      // One request per migration: the Management API allows 120 a minute.
      await sql(`${m.sql}\n;INSERT INTO smartpos_admin.migrations(name) VALUES ('${m.name.replace(/'/g, "''")}') ON CONFLICT DO NOTHING`);
      applied++;
    }

    const warnings: string[] = [];
    step = "turning off public sign-ups";
    try { await mgmt(`/projects/${ref}/config/auth`, { method: "PATCH", body: JSON.stringify({ disable_signup: true }) }); }
    catch (e) { warnings.push(`Could not turn off public sign-ups automatically (${(e as Error).message}). Turn it off in the project's Authentication settings.`); }

    const customer = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });
    let password: string | null = null;
    step = "creating the restaurant";
    // Not `branches`: 0018 puts a placeholder branch in every empty database.
    const [found] = await sql(`SELECT l.auth_uid, l.branch_id,
        GREATEST(u.last_sign_in_at, (SELECT max(last_sign_in_at) FROM auth.users WHERE lower(email) = ${quote(email)})) AS last_sign_in_at,
        COALESCE((SELECT id::text FROM auth.users WHERE lower(email) = ${quote(email)} LIMIT 1), u.id::text) AS user_id
      FROM (SELECT 1) one LEFT JOIN public.branch_logins l ON true LEFT JOIN auth.users u ON u.id::text = l.auth_uid
      ORDER BY u.last_sign_in_at DESC NULLS LAST LIMIT 1`);
    if (found.auth_uid && sameCustomer) {
      warnings.push("The restaurant was already set up on this project; its sign-in and password were kept.");
    } else {
      // Not registered yet, so an earlier run stopped half-way and its password was never shown: set a new one.
      if (found.last_sign_in_at) throw new Error("this project already has a sign-in in use, so its password was not changed");
      password = tempPassword();
      const login = { email, password, email_confirm: true };
      const { data: saved, error: uErr } = found.user_id
        ? await customer.auth.admin.updateUserById(found.user_id, login)
        : await customer.auth.admin.createUser(login);
      if (uErr || !saved?.user) throw new Error(uErr?.message || "could not create the branch sign-in");
      const orgId = uid("org"), branchId = found.branch_id ?? uid("branch"), name = quote(tenantName);
      // One request, so all of it is saved or none.
      await sql((found.auth_uid
        ? `UPDATE public.branch_logins SET auth_uid = ${quote(saved.user.id)}, email = ${quote(email)} WHERE auth_uid = ${quote(found.auth_uid)};`
        : `INSERT INTO public.organizations(id, name, owner_email, status) VALUES (${quote(orgId)}, ${name}, ${quote(email)}, 'active');
           INSERT INTO public.branches(id, org_id, name, status, enabled_features) VALUES (${quote(branchId)}, ${quote(orgId)}, ${name}, 'active', '{}');
           INSERT INTO public.branch_logins(auth_uid, branch_id, email, label) VALUES (${quote(saved.user.id)}, ${quote(branchId)}, ${quote(email)}, ${name});`)
        + `INSERT INTO public.branch_settings(branch_id, business_name) VALUES (${quote(branchId)}, ${name})
           ON CONFLICT (branch_id) DO UPDATE SET business_name = EXCLUDED.business_name;`);
    }

    step = "signing the licence";
    const payload = JSON.stringify({ v: 1, ref, tenant: tenantName, issued: new Date().toISOString().slice(0, 10) });
    const key = await crypto.subtle.importKey("pkcs8", fromB64(privateKey), { name: "Ed25519" }, false, ["sign"]);
    const sig = b64(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(payload))));
    const { error: lErr } = await customer.from("smartpos_license").upsert({ id: true, payload, sig, updated_at: new Date().toISOString() });
    if (lErr) throw new Error(`storing the licence: ${lErr.message}`);

    step = "registering the customer";
    const { error: rErr } = await main.from("onetime_tenants").upsert({
      id: `ot-${ref}`, name: tenantName, email, project_ref: ref, project_url: projectUrl, anon_key: anonKey,
      license: { payload, sig },
    }, { onConflict: "project_ref" });
    if (rErr) throw new Error(rErr.message);

    return json({ success: true, email, tempPassword: password, projectRef: ref, migrationsApplied: applied, warnings });
  } catch (e) {
    console.error("[setup-onetime-tenant]", step, e);
    return json({ success: false, error: `Failed while ${step}: ${(e as Error).message}` }, 400);
  }
});

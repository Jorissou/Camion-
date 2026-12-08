// Fonction Supabase « camion-rappel » : envoie la notification du matin.
// À coller dans Supabase > Edge Functions > Deploy a new function > Via Editor,
// nom : camion-rappel, puis désactiver « Verify JWT » dans ses réglages.
// Aucune clé secrète ici : la fonction crée ses propres clés au premier usage
// et les garde dans la table privée camion_push_config.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Cfg = { public_key: string; private_key: string; cron_token: string };
async function config(): Promise<Cfg> {
  const { data } = await sb.from("camion_push_config").select("public_key,private_key,cron_token").eq("id", 1).maybeSingle();
  if (data?.public_key && data?.private_key && data?.cron_token) return data as Cfg;
  const k = webpush.generateVAPIDKeys();
  const row = { id: 1, public_key: k.publicKey, private_key: k.privateKey, cron_token: crypto.randomUUID() };
  await sb.from("camion_push_config").upsert(row, { onConflict: "id", ignoreDuplicates: true });
  const again = await sb.from("camion_push_config").select("public_key,private_key,cron_token").eq("id", 1).single();
  return again.data as Cfg;
}

async function message(userId: string) {
  const { data } = await sb.from("budget_docs").select("data").eq("user_id", userId).eq("coll", "camion").eq("deleted", false);
  const items = (data ?? []).map((r: { data: Record<string, unknown> }) => r.data || {});
  const conso = items.filter((i) => i.cat !== "outil" && typeof i.qty === "number" && (i.qty as number) <= 0).map((i) => String(i.name));
  const outils = items.filter((i) => i.cat === "outil" && i.have === false).map((i) => String(i.name));
  const n = conso.length + outils.length;
  if (!n) return { title: "Camion complet", body: "Rien ne manque dans le camion aujourd'hui." };
  const parts = [];
  if (conso.length) parts.push("À racheter : " + conso.join(", "));
  if (outils.length) parts.push("Outils manquants : " + outils.join(", "));
  return { title: n === 1 ? "1 chose manque dans le camion" : n + " choses manquent dans le camion", body: parts.join("\n") };
}

async function sendTo(userIds: string[] | null) {
  const cfg = await config();
  webpush.setVapidDetails("https://jorissou.github.io/Camion-/", cfg.public_key, cfg.private_key);
  let q = sb.from("camion_push_subs").select("endpoint,user_id,sub");
  if (userIds) q = q.in("user_id", userIds);
  const { data: subs } = await q;
  const cache = new Map<string, { title: string; body: string }>();
  let sent = 0;
  for (const s of subs ?? []) {
    if (!cache.has(s.user_id)) cache.set(s.user_id, await message(s.user_id));
    try {
      await webpush.sendNotification(s.sub, JSON.stringify(cache.get(s.user_id)), { TTL: 6 * 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("camion_push_subs").delete().eq("endpoint", s.endpoint);
    }
  }
  return sent;
}

function parisNow() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date());
  return { hour: Number(p.find((x) => x.type === "hour")?.value), day: p.find((x) => x.type === "weekday")?.value };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const action = new URL(req.url).searchParams.get("action");
  try {
    if (action === "key") return json({ publicKey: (await config()).public_key });

    if (action === "test" && req.method === "POST") {
      const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await sb.auth.getUser(jwt);
      if (!data?.user) return json({ error: "non connecté" }, 401);
      return json({ sent: await sendTo([data.user.id]) });
    }

    if (action === "cron" && req.method === "POST") {
      const cfg = await config();
      if (req.headers.get("x-cron-token") !== cfg.cron_token) return json({ error: "interdit" }, 403);
      const { hour, day } = parisNow();
      // deux horaires dans le cron (heure d'hiver / d'été) : on n'envoie qu'à 6h, heure de Paris, en semaine
      if (hour !== 6 || day === "Sat" || day === "Sun") return json({ skipped: true });
      return json({ sent: await sendTo(null) });
    }
    return json({ error: "action inconnue" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});

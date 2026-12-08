// Fonction Supabase « Camion-rappel » : envoie la notification du matin, à l'heure choisie dans l'appli.
// À coller dans Supabase > Edge Functions, puis désactiver « Verify JWT » dans ses réglages.
// Aucune clé secrète ici : la fonction crée ses propres clés au premier usage
// et les garde dans la table privée camion_push_config. Elle parle directement
// à la base (SUPABASE_DB_URL, fourni automatiquement par Supabase).
import webpush from "npm:web-push@3.6.7";
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUPA = Deno.env.get("SUPABASE_URL")!;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Cfg = { public_key: string; private_key: string; cron_token: string };
async function config(): Promise<Cfg> {
  let rows = await sql`select public_key, private_key, cron_token from public.camion_push_config where id = 1`;
  if (!rows.length || !rows[0].public_key) {
    const k = webpush.generateVAPIDKeys();
    await sql`insert into public.camion_push_config (id, public_key, private_key, cron_token)
              values (1, ${k.publicKey}, ${k.privateKey}, ${crypto.randomUUID()})
              on conflict (id) do update set public_key = excluded.public_key, private_key = excluded.private_key, cron_token = excluded.cron_token
              where public.camion_push_config.public_key is null`;
    rows = await sql`select public_key, private_key, cron_token from public.camion_push_config where id = 1`;
  }
  return rows[0] as unknown as Cfg;
}

async function message(userId: string) {
  const rows = await sql`select data from public.budget_docs where user_id = ${userId} and coll = 'camion' and not deleted`;
  const items = rows.map((r) => (r.data || {}) as Record<string, unknown>);
  const conso = items.filter((i) => i.cat !== "outil" && typeof i.qty === "number" && (i.qty as number) <= 0).map((i) => String(i.name));
  const outils = items.filter((i) => i.cat === "outil" && i.have === false).map((i) => String(i.name));
  const n = conso.length + outils.length;
  if (!n) return { title: "Camion complet", body: "Rien ne manque dans le camion aujourd'hui." };
  const parts: string[] = [];
  if (conso.length) parts.push("À racheter : " + conso.join(", "));
  if (outils.length) parts.push("Outils manquants : " + outils.join(", "));
  return { title: n === 1 ? "1 chose manque dans le camion" : n + " choses manquent dans le camion", body: parts.join("\n") };
}

type Sub = { endpoint: string; user_id: string; sub: unknown };
async function sendTo(subs: Sub[], markSent: string | null) {
  const cfg = await config();
  webpush.setVapidDetails("https://jorissou.github.io/Camion-/", cfg.public_key, cfg.private_key);
  const cache = new Map<string, { title: string; body: string }>();
  let sent = 0;
  const errors: string[] = [];
  for (const s of subs) {
    if (!cache.has(s.user_id)) cache.set(s.user_id, await message(s.user_id));
    try {
      await webpush.sendNotification(s.sub as any, JSON.stringify(cache.get(s.user_id)), { TTL: 6 * 3600 });
      sent++;
      if (markSent) await sql`update public.camion_push_subs set last_sent = ${markSent} where endpoint = ${s.endpoint}`;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sql`delete from public.camion_push_subs where endpoint = ${s.endpoint}`;
      else errors.push(String(code || (e as Error).message));
    }
  }
  return { sent, subscriptions: subs.length, errors };
}

function parisNow() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)?.value || "";
  return { hhmm: g("hour") + ":" + g("minute"), date: g("year") + "-" + g("month") + "-" + g("day"), day: g("weekday") };
}
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const action = new URL(req.url).searchParams.get("action");
  try {
    if (action === "key") return json({ publicKey: (await config()).public_key });

    if (action === "test" && req.method === "POST") {
      // vérifie qui appelle, avec la clé publique et le jeton envoyés par l'appli
      const r = await fetch(SUPA + "/auth/v1/user", {
        headers: { apikey: req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "", Authorization: req.headers.get("authorization") || "" },
      });
      const u = r.ok ? await r.json() : null;
      if (!u?.id) return json({ error: "non connecté" }, 401);
      const subs = await sql`select endpoint, user_id::text as user_id, sub from public.camion_push_subs where user_id = ${u.id}`;
      return json(await sendTo(subs as unknown as Sub[], null));
    }

    if (action === "cron" && req.method === "POST") {
      const cfg = await config();
      if (req.headers.get("x-cron-token") !== cfg.cron_token) return json({ error: "interdit" }, 403);
      // appelée toutes les 5 minutes : envoie à chaque téléphone dont l'heure choisie est arrivée
      // (en semaine, au plus une fois par jour, et dans la demi-heure qui suit l'heure choisie)
      const now = parisNow();
      if (now.day === "Sat" || now.day === "Sun") return json({ skipped: "week-end" });
      const all = await sql`select endpoint, user_id::text as user_id, sub, remind_at from public.camion_push_subs
                            where last_sent is null or last_sent < ${now.date}::date`;
      const nowMin = minutes(now.hhmm);
      const due = all.filter((r) => { const d = nowMin - minutes(String(r.remind_at)); return d >= 0 && d < 30; });
      return json(await sendTo(due as unknown as Sub[], now.date));
    }
    return json({ error: "action inconnue" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const env = (n: string) => Deno.env.get(n) ?? "";
const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
const db = createClient(env("SUPABASE_URL"),
  keys ? JSON.parse(keys).default : env("SUPABASE_SERVICE_ROLE_KEY"));

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Méthode refusée" }, 405);

  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return reply({ error: "Non connecté" }, 401);
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return reply({ error: "Non connecté" }, 401);

  const body = await req.json().catch(() => ({}));
  const publicKey = env("VAPID_PUBLIC_KEY"), privateKey = env("VAPID_PRIVATE_KEY"), subject = env("VAPID_SUBJECT");
  if (!publicKey || !privateKey || !subject) return reply({ error: "Secrets VAPID non configurés" }, 503);
  try { webpush.setVapidDetails(subject, publicKey, privateKey); }
  catch (e) { console.error("VAPID", (e as Error).message); return reply({ error: "Secrets VAPID invalides" }, 503); }

  // La clé publique peut être donnée au client. La clé privée ne sort jamais.
  if (body.action === "public-key") return reply({ publicKey });

  const messageId = body.message_id;
  if (!messageId) return reply({ error: "message_id manquant" }, 400);

  // get_push_recipients vérifie l'expéditeur, l'appartenance, les blocages et les sourdines.
  const { data, error } = await db.rpc("get_push_recipients",
    { p_message_id: messageId, p_sender_id: user.id });
  if (error) { console.error(error.message); return reply({ error: "Erreur serveur" }, 500); }
  if (!data?.length) return reply({ sent: 0 });

  const { data: msg } = await db.from("messages").select("conversation_id").eq("id", messageId).single();
  const { data: sender } = await db.from("profiles").select("full_name,username").eq("id", user.id).maybeSingle();
  const payload = JSON.stringify({
    title: "♥ " + (sender?.full_name || sender?.username || "LOVE Messenger"),
    body: "Nouveau message",
    tag: "love-" + msg?.conversation_id,
    url: "./?conversation=" + msg?.conversation_id,
  });

  let sent = 0;
  await Promise.all(data.map(async (s: any) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } },
        payload, { TTL: 3600, urgency: "high" });
      sent++;
    } catch (e: any) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await db.from("push_subscriptions").update({ is_active: false }).eq("id", s.subscription_id);
      } else console.error("Push", e.statusCode);
    }
  }));
  return reply({ sent });
});

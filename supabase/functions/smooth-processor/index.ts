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

// Aperçu lisible selon le type de message.
function preview(m: any): string {
  if (m.message_type === "audio") return "🎙️ Vocal";
  if (m.message_type === "image") return "📷 Photo";
  if (m.message_type === "file") return "📎 Fichier";
  const text = String(m.content ?? "").trim();
  return text.length > 120 ? text.slice(0, 117) + "…" : text || "Nouveau message";
}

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

  // Appel entrant : notifie le destinataire seulement s'il partage une discussion avec l'appelant.
  // Le nom est lu en base, jamais envoyé par le client.
  if (body.action === "call") {
    const to = String(body.to ?? ""), callId = String(body.callId ?? ""), video = Boolean(body.video);
    if (!to || to === user.id || !/^[0-9a-f-]{36}$/i.test(callId)) return reply({ error: "Appel invalide" }, 400);
    const { data: mine } = await db.from("conversation_members").select("conversation_id").eq("user_id", user.id);
    const myConvs = (mine ?? []).map((r: any) => r.conversation_id);
    if (!myConvs.length) return reply({ error: "Pas de discussion partagée" }, 403);
    const { count } = await db.from("conversation_members").select("conversation_id", { count: "exact", head: true })
      .eq("user_id", to).in("conversation_id", myConvs);
    if (!count) return reply({ error: "Pas de discussion partagée" }, 403);

    const [{ data: subs }, { data: profile }] = await Promise.all([
      db.from("push_subscriptions").select("id,endpoint,p256dh,auth").eq("user_id", to).eq("is_active", true),
      db.from("profiles").select("full_name,username").eq("id", user.id).maybeSingle(),
    ]);
    const name = profile?.full_name || profile?.username || "Membre";
    const payload = JSON.stringify({
      title: "📞 Appel entrant",
      body: `${name} — appel ${video ? "vidéo" : "audio"}`,
      tag: "call-" + callId,
      url: "./?call=" + callId,
      type: "call",
      requireInteraction: true,
    });
    let sent = 0;
    await Promise.all((subs ?? []).map(async (s: any) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload, { TTL: 60, urgency: "high" });
        sent++;
      } catch (e: any) {
        if (e.statusCode === 404 || e.statusCode === 410) {
          await db.from("push_subscriptions").update({ is_active: false }).eq("id", s.id);
        } else console.error("Push appel", e.statusCode);
      }
    }));
    return reply({ sent });
  }

  const messageId = body.message_id;
  if (!messageId) return reply({ error: "message_id manquant" }, 400);

  // Vérifie en base : expéditeur, appartenance, blocages, sourdines. Le message de l'expéditeur n'est jamais renvoyé à lui-même.
  const { data: recipients, error } = await db.rpc("get_push_recipients",
    { p_message_id: messageId, p_sender_id: user.id });
  if (error) { console.error(error.message); return reply({ error: "Erreur serveur" }, 500); }
  if (!recipients?.length) return reply({ sent: 0 });

  const { data: m } = await db.from("messages")
    .select("content,message_type,conversation_id").eq("id", messageId).maybeSingle();
  if (!m) return reply({ sent: 0 });

  const [{ data: sender }, { data: conv }] = await Promise.all([
    db.from("profiles").select("full_name,username,avatar_url").eq("id", user.id).maybeSingle(),
    db.from("conversations").select("name,is_group").eq("id", m.conversation_id).maybeSingle(),
  ]);
  const senderName = sender?.full_name || sender?.username || "BARODA MESSENGER";
  const title = conv?.is_group ? (conv.name || "Groupe") : senderName;
  const text = conv?.is_group ? `${senderName} : ${preview(m)}` : preview(m);
  const icon = sender?.avatar_url && /^https:\/\//.test(sender.avatar_url) ? sender.avatar_url : undefined;

  const payload = JSON.stringify({
    title: "♥ " + title,
    body: text,
    icon,
    tag: "conv-" + m.conversation_id,
    url: "./?conversation=" + m.conversation_id,
  });

  let sent = 0;
  await Promise.all(recipients.map(async (s: any) => {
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

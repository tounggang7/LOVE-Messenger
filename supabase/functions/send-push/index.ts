import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const APP_ORIGIN = "https://tounggang7.github.io";
const APP_URL = `${APP_ORIGIN}/LOVE-Messenger/`;
const corsHeaders = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

type PushSubscriptionRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_id: string;
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isSupportedPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && [
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "push.services.mozilla.com",
      "web.push.apple.com",
    ].includes(url.hostname);
  } catch {
    return false;
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Méthode non autorisée." }, 405);
  }
  if (request.headers.get("origin") && request.headers.get("origin") !== APP_ORIGIN) {
    return jsonResponse({ error: "Origine non autorisée." }, 403);
  }
  const authorization = request.headers.get("authorization");
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return jsonResponse({ error: "Authentification requise." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT");
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
    return jsonResponse({ error: "Configuration push incomplète côté serveur." }, 503);
  }
  if (!/^(mailto:|https:\/\/)/i.test(vapidSubject)) {
    return jsonResponse({ error: "VAPID_SUBJECT doit être une URL HTTPS ou une adresse mailto:." }, 503);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData.user) {
    return jsonResponse({ error: "Session invalide ou expirée." }, 401);
  }

  let payload: { message_id?: unknown; test?: unknown };
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 8_192) {
      return jsonResponse({ error: "Requête trop volumineuse." }, 413);
    }
    payload = JSON.parse(body);
  } catch {
    return jsonResponse({ error: "Corps JSON invalide." }, 400);
  }

  const isTest = payload.test === true;
  const messageId = typeof payload.message_id === "string" ? payload.message_id : "";
  if ((!isTest && !messageId) || (isTest && messageId)) {
    return jsonResponse({ error: "Fournissez un message_id valide ou demandez un test." }, 400);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let recipientIds: string[] = [];
  let conversationId: string | null = null;
  let senderName = "BARODA MESSENGER";
  let messagePreview = "";
  let messageType = "text";

  if (isTest) {
    recipientIds = [authData.user.id];
    messagePreview = "Les notifications push sont configurées sur cet appareil.";
  } else {
    const { data: message, error: messageError } = await admin
      .from("messages")
      .select("id, conversation_id, sender_id, content, message_type")
      .eq("id", messageId)
      .maybeSingle();
    if (messageError) return jsonResponse({ error: "Impossible de vérifier le message." }, 500);
    if (!message || message.sender_id !== authData.user.id) {
      return jsonResponse({ error: "Vous ne pouvez notifier que pour votre propre message." }, 403);
    }

    conversationId = message.conversation_id;
    messageType = message.message_type;
    const { data: members, error: membersError } = await admin
      .from("conversation_members")
      .select("user_id")
      .eq("conversation_id", conversationId);
    if (membersError) return jsonResponse({ error: "Impossible de vérifier les membres." }, 500);
    recipientIds = [...new Set((members ?? [])
      .map((member) => member.user_id)
      .filter((id) => id !== authData.user.id))];

    const { data: sender } = await admin
      .from("profiles")
      .select("full_name, username")
      .eq("id", authData.user.id)
      .maybeSingle();
    senderName = sender?.full_name || sender?.username || "Nouveau message";
    if (messageType === "text") messagePreview = String(message.content ?? "").slice(0, 180);
    else if (messageType === "image") messagePreview = "Vous a envoyé une image.";
    else if (messageType === "audio") messagePreview = "Vous a envoyé un message vocal.";
    else messagePreview = "Vous a envoyé un fichier.";
  }

  if (!recipientIds.length) return jsonResponse({ sent: 0, skipped: 0, failed: 0 });

  const [subscriptionResult, preferenceResult, muteResult, blockResult] = await Promise.all([
    admin.from("push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth, device_id")
      .in("user_id", recipientIds),
    admin.from("push_preferences")
      .select("user_id, show_message_preview")
      .in("user_id", recipientIds),
    conversationId
      ? admin.from("muted_conversations").select("user_id")
        .eq("conversation_id", conversationId).in("user_id", recipientIds)
      : Promise.resolve({ data: [], error: null }),
    !isTest
      ? admin.from("blocked_users").select("user_id")
        .eq("blocked_user_id", authData.user.id).in("user_id", recipientIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (subscriptionResult.error || preferenceResult.error || muteResult.error || blockResult.error) {
    return jsonResponse({ error: "Impossible de charger les préférences push." }, 500);
  }

  const subscriptions = (subscriptionResult.data ?? []) as PushSubscriptionRow[];
  if (!subscriptions.length) return jsonResponse({ sent: 0, skipped: recipientIds.length, failed: 0 });

  const mutedUsers = new Set((muteResult.data ?? []).map((item) => item.user_id));
  const blockedUsers = new Set((blockResult.data ?? []).map((item) => item.user_id));
  const preferences = new Map((preferenceResult.data ?? []).map((item) => [
    item.user_id,
    item.show_message_preview,
  ]));

  const deviceIds = [...new Set(subscriptions.map((subscription) => subscription.device_id))];
  const activeSince = new Date(Date.now() - 60_000).toISOString();
  const activeResult = conversationId && deviceIds.length
    ? await admin.from("active_conversation_devices")
      .select("user_id, device_id")
      .eq("conversation_id", conversationId)
      .in("user_id", recipientIds)
      .in("device_id", deviceIds)
      .gte("updated_at", activeSince)
    : { data: [], error: null };
  if (activeResult.error) return jsonResponse({ error: "Impossible de vérifier les appareils actifs." }, 500);
  const activeDevices = new Set((activeResult.data ?? []).map((device) => `${device.user_id}:${device.device_id}`));

  const conversation = conversationId
    ? await admin.from("conversations").select("name").eq("id", conversationId).maybeSingle()
    : { data: null };
  const results = await Promise.all(subscriptions.map(async (subscription) => {
    if (
      mutedUsers.has(subscription.user_id) ||
      blockedUsers.has(subscription.user_id) ||
      (conversationId && activeDevices.has(`${subscription.user_id}:${subscription.device_id}`))
    ) {
      return { sent: false, skipped: true };
    }
    if (!isSupportedPushEndpoint(subscription.endpoint)) {
      await admin.from("push_subscriptions").delete().eq("id", subscription.id);
      return { sent: false, skipped: true };
    }

    const showPreview = isTest || preferences.get(subscription.user_id) === true;
    const title = isTest ? "BARODA MESSENGER — test" : senderName;
    const body = isTest
      ? messagePreview
      : showPreview
      ? `${conversation.data?.name ? `${conversation.data.name} — ` : ""}${messagePreview}`
      : conversation.data?.name
      ? `Nouveau message dans ${conversation.data.name}.`
      : "Vous avez reçu un nouveau message.";
    const notification = {
      title,
      body,
      icon: `${APP_URL}assets/love-icon.svg`,
      badge: `${APP_URL}assets/love-icon.svg`,
      tag: conversationId ? `love-${conversationId}` : "love-push-test",
      url: conversationId ? `${APP_URL}?conversation=${encodeURIComponent(conversationId)}` : APP_URL,
      conversation_id: conversationId,
    };

    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        JSON.stringify(notification),
        {
          TTL: 60 * 60,
          vapidDetails: {
            subject: vapidSubject,
            publicKey: vapidPublicKey,
            privateKey: vapidPrivateKey,
          },
        },
      );
      return { sent: true, skipped: false };
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await admin.from("push_subscriptions").delete().eq("id", subscription.id);
        return { sent: false, skipped: true };
      }
      console.error("Web Push send failed", { statusCode: statusCode ?? "unknown" });
      return { sent: false, skipped: false };
    }
  }));

  const sent = results.filter((result) => result.sent).length;
  const skipped = results.filter((result) => result.skipped).length;
  const failed = results.length - sent - skipped;
  return jsonResponse({ sent, skipped, failed }, failed > 0 && sent === 0 ? 502 : 200);
});

// Renvoie le tableau ICE Servers Metered (STUN + TURN) à un utilisateur connecté.
// La clé Metered reste dans les secrets Supabase : elle n'est jamais envoyée au navigateur.
// Secrets requis : METERED_APP_NAME (ex. baroda-messenger) et METERED_API_KEY.
const CORS = {
  "Access-Control-Allow-Origin": "https://tounggang7.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);

  const appName = Deno.env.get("METERED_APP_NAME");
  const apiKey = Deno.env.get("METERED_API_KEY");
  if (!appName || !apiKey) return json({ error: "TURN non configuré sur le serveur" }, 503);

  let response: Response;
  try {
    response = await fetch(
      `https://${appName}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
    );
  } catch (_e) {
    return json({ error: "Fournisseur TURN injoignable" }, 502);
  }
  if (!response.ok) return json({ error: "Fournisseur TURN indisponible" }, 502);

  const iceServers = await response.json().catch(() => null);
  if (!Array.isArray(iceServers) || iceServers.length === 0) return json({ error: "Réponse TURN invalide" }, 502);

  return json({ iceServers });
});

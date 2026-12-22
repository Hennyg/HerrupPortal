// POST /api/kontakter-ocr  { image: <base64>, mimeType }  → felterne fra IFS-skærmbilledet
// Bruger portalens CHATGTP_AI_KEY. Forbruget logges som de øvrige AI-funktioner.
const K = require("../_kontakter");
const { logAi } = require("../_aiLog");

const MODEL = "gpt-4o";
const PROMPT = `Du ser et skærmbillede fra et IFS-system med kontaktoplysninger.
Udtræk de viste felter og returner KUN valid JSON – ingen markdown, ingen forklaring, ingen ekstra nøgler.
Brug præcis dette format (tomme felter sættes til tomme strenge):
{"Konto":"","Kontonavn":"","Adresse 1":"","Postnummer":"","Bynavn":"","Telefon":"","Kontaktperson":"","E-mail til Kontaktperson":"","Mobiltelefon":""}`;

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req)) return;
  const key = process.env.CHATGTP_AI_KEY;
  if (!key) return K.json(context, 500, { error: "Miljøvariablen CHATGTP_AI_KEY mangler" });

  const image = K.text(req.body?.image);
  const mimeType = K.text(req.body?.mimeType) || "image/png";
  if (!image || !/^image\/(png|jpeg|webp|gif)$/.test(mimeType)) return K.json(context, 400, { error: "Indsæt et billede først" });

  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 400,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: [
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${image}`, detail: "high" } },
          { type: "text", text: PROMPT }
        ] }]
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return K.json(context, 502, { error: data?.error?.message || `OpenAI svarede ${r.status}` });
    await logAi(context, req, { kilde: "kontakter", opgave: "billede til kontakt", model: data.model || MODEL, usage: data.usage, responseId: data.id });
    let felter;
    try { felter = JSON.parse(data.choices[0].message.content); }
    catch { return K.json(context, 502, { error: "AI kunne ikke læse billedet. Prøv et tydeligere skærmbillede." }); }
    return K.json(context, 200, felter);
  } catch (e) { return K.fail(context, "kontakter-ocr", e); }
};

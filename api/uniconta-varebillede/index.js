// /api/uniconta-varebillede/index.js
// GET /api/uniconta/varebillede?item=<varenr.>  → billedet af varen (jpg/png)
//
// App setting "varelager_billeder" er en skabelon, hvor "xx" erstattes af
// varenummeret, fx  \\10.0.0.5\drev\Varebilleder\xx.jpg
// Skabelonen må også være en URL (fx Azure Blob):  https://.../varebilleder/xx.jpg
//
// Svar:  200 = billede · 404 = intet billede for varen
//        403 = ingen adgang til billedmappen/-filen · 503 = billedmappen kan ikke nås
const fs = require("fs/promises");
const path = require("path");
const A = require("../_unicontaAccess");

const TYPES = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp" };

function skabelon() {
  return String(process.env.varelager_billeder || process.env.VARELAGER_BILLEDER || "").trim();
}

// Erstat det sidste "xx" (filnavnet) med varenummeret
function byggSti(tpl, item) {
  const i = tpl.toLowerCase().lastIndexOf("xx");
  return i < 0 ? null : tpl.slice(0, i) + item + tpl.slice(i + 2);
}

function svar(context, status, body, headers = {}) {
  context.res = { status, body, isRaw: true, headers: { "Cache-Control": "private, max-age=3600", ...headers } };
}

module.exports = async function (context, req) {
  const user = await A.requireUniconta(context, req, "varelager");
  if (!user) return;

  const item = String(req.query.item || "").trim();
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(item) || item.includes("..")) {
    return A.json(context, 400, { error: "Ugyldigt varenummer" });
  }

  const tpl = skabelon();
  if (!tpl) return A.json(context, 503, { error: "varelager_billeder er ikke sat op", kode: "ikke-sat-op" });
  const kilde = byggSti(tpl, item);
  if (!kilde) return A.json(context, 503, { error: "varelager_billeder skal indeholde xx (varenummeret)", kode: "ikke-sat-op" });

  // ── URL (fx Blob Storage) ────────────────────────────────────────────────
  if (/^https?:\/\//i.test(kilde)) {
    try {
      const r = await fetch(kilde);
      if (r.status === 404) return A.json(context, 404, { error: "Intet billede", kode: "intet" });
      if (r.status === 401 || r.status === 403) return A.json(context, 403, { error: "Ingen adgang til billedet", kode: "ingen-adgang" });
      if (!r.ok) return A.json(context, 502, { error: `Billedet kunne ikke hentes (HTTP ${r.status})`, kode: "fejl" });
      const buf = Buffer.from(await r.arrayBuffer());
      return svar(context, 200, buf, { "Content-Type": r.headers.get("content-type") || "image/jpeg" });
    } catch (e) {
      context.log.warn("varebillede URL:", e.message);
      return A.json(context, 503, { error: "Billedserveren kan ikke nås", kode: "ingen-adgang" });
    }
  }

  // ── Fil / netværksdrev (\\server\share\...) ─────────────────────────────
  const ext = path.extname(kilde).toLowerCase();
  try {
    const buf = await fs.readFile(kilde);
    return svar(context, 200, buf, { "Content-Type": TYPES[ext] || "image/jpeg" });
  } catch (e) {
    if (e.code === "EACCES" || e.code === "EPERM") {
      return A.json(context, 403, { error: "Ingen adgang til billedmappen", kode: "ingen-adgang" });
    }
    if (e.code === "ENOENT") {
      // Findes mappen? Ellers kan drevet ikke nås fra serveren.
      try { await fs.access(path.dirname(kilde)); }
      catch (e2) {
        context.log.warn("varebillede: mappen kan ikke nås:", path.dirname(kilde), e2.code);
        return A.json(context, 503, { error: "Billedmappen kan ikke nås", kode: "ingen-adgang" });
      }
      return A.json(context, 404, { error: "Intet billede", kode: "intet" });
    }
    context.log.warn("varebillede:", kilde, e.code, e.message);
    return A.json(context, 503, { error: "Billedmappen kan ikke nås", kode: "ingen-adgang" });
  }
};

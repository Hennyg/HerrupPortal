// /api/uniconta-varebillede/index.js
// GET /api/uniconta/varebillede?item=<varenr.>  → billedet af varen (jpg/png)
//
// App setting "varelager_billeder" kan være
//   – en skabelon, hvor "xx" erstattes af varenummeret:  \\10.0.0.5\drev\Varebilleder\xx.jpg
//   – blot mappen:  \\10.0.0.5\drev\Varebilleder   → <varenr>.jpg / .jpeg / .png prøves
//   – en URL (fx Azure Blob):  https://.../varebilleder/xx.jpg  eller  https://.../varebilleder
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

// Mulige placeringer af billedet. Med "xx" erstattes det sidste "xx" af
// varenummeret; ellers er værdien en mappe, og de almindelige filtyper prøves.
function kandidater(tpl, item) {
  const i = tpl.toLowerCase().lastIndexOf("xx");
  if (i >= 0) return [tpl.slice(0, i) + item + tpl.slice(i + 2)];
  const erUrl = /^https?:\/\//i.test(tpl);
  const sep = erUrl || !tpl.includes("\\") ? "/" : "\\";
  const mappe = tpl.replace(/[\\/]+$/, "");
  return [".jpg", ".jpeg", ".png"].map(ext => mappe + sep + item + ext);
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
  const liste = kandidater(tpl, item);

  // ── URL (fx Blob Storage) ────────────────────────────────────────────────
  if (/^https?:\/\//i.test(tpl)) {
    for (const kilde of liste) {
      try {
        const r = await fetch(kilde);
        if (r.status === 404) continue;
        if (r.status === 401 || r.status === 403) return A.json(context, 403, { error: "Ingen adgang til billedet", kode: "ingen-adgang" });
        if (!r.ok) return A.json(context, 502, { error: `Billedet kunne ikke hentes (HTTP ${r.status})`, kode: "fejl" });
        const buf = Buffer.from(await r.arrayBuffer());
        return svar(context, 200, buf, { "Content-Type": r.headers.get("content-type") || "image/jpeg" });
      } catch (e) {
        context.log.warn("varebillede URL:", e.message);
        return A.json(context, 503, { error: "Billedserveren kan ikke nås", kode: "ingen-adgang" });
      }
    }
    return A.json(context, 404, { error: "Intet billede", kode: "intet" });
  }

  // ── Fil / netværksdrev (\\server\share\...) ─────────────────────────────
  for (const kilde of liste) {
    try {
      const buf = await fs.readFile(kilde);
      return svar(context, 200, buf, { "Content-Type": TYPES[path.extname(kilde).toLowerCase()] || "image/jpeg" });
    } catch (e) {
      if (e.code === "ENOENT") continue;
      if (e.code === "EACCES" || e.code === "EPERM") {
        return A.json(context, 403, { error: "Ingen adgang til billedmappen", kode: "ingen-adgang" });
      }
      context.log.warn("varebillede:", kilde, e.code, e.message);
      return A.json(context, 503, { error: "Billedmappen kan ikke nås", kode: "ingen-adgang" });
    }
  }
  // Ingen af filerne fandtes. Findes mappen? Ellers kan drevet ikke nås fra serveren.
  const mappe = path.win32.dirname(liste[0]);
  try { await fs.access(mappe); }
  catch (e2) {
    context.log.warn("varebillede: mappen kan ikke nås:", mappe, e2.code);
    return A.json(context, 503, { error: "Billedmappen kan ikke nås fra serveren", kode: "ingen-adgang" });
  }
  return A.json(context, 404, { error: "Intet billede", kode: "intet" });
};

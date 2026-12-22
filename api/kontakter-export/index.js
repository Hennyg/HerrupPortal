// GET /api/kontakter-export?search=… → CSV med kontakterne
const K = require("../_kontakter");

const esc = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req)) return;
  try {
    const q = K.text(req.query?.search).toLowerCase();
    const rows = (await K.hentKontakter()).map(K.fromContact)
      .filter(m => !q || K.FIELDS.map(f => m[f]).join(" | ").toLowerCase().includes(q))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, "da"));
    const csv = [K.FIELDS.map(f => K.LABELS[f]), ...rows.map(m => K.FIELDS.map(f => esc(m[f])))].map(r => r.join(",")).join("\n");
    context.res = {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="kontakter_${new Date().toISOString().slice(0, 10)}.csv"`
      },
      body: "\ufeff" + csv
    };
  } catch (e) { return K.fail(context, "kontakter-export", e); }
};

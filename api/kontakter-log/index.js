// GET /api/kontakter-log?top=200 → { items: [...] }
const K = require("../_kontakter");

const COLS = {
  id: "crd52_lch_kontaktlogid", name: "crd52_lch_name", action: "crd52_lch_action", contactName: "crd52_lch_contactname",
  performedAt: "crd52_lch_performedat", performedBy: "crd52_lch_performedby", performedByUpn: "crd52_lch_performedbyupn",
  source: "crd52_lch_source", status: "crd52_lch_status", details: "crd52_lch_details", changes: "crd52_lch_changes"
};

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req)) return;
  try {
    const top = Math.min(Math.max(parseInt(req.query?.top, 10) || 200, 1), 500);
    const r = await K.dv("GET", `${K.LOG_SET}?$top=${top}&$orderby=${COLS.performedAt} desc&$select=${Object.values(COLS).join(",")}`);
    const items = (r?.value || []).map(x => Object.fromEntries(Object.entries(COLS).map(([k, c]) => [k, x[c] ?? ""])));
    return K.json(context, 200, { items });
  } catch (e) { return K.fail(context, "kontakter-log", e); }
};

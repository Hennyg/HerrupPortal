// GET /api/kontakter-adgang → { bruger, admin, email }
const K = require("../_kontakter");

module.exports = async function (context, req) {
  const me = await K.requireAccess(context, req);
  if (me) K.json(context, 200, me);
};

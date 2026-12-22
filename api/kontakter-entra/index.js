// GET /api/kontakter-entra → [{ id, userType, ...model }]  (kun kontakteradmin)
const K = require("../_kontakter");

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req, { admin: true })) return;
  try {
    const users = await K.graphAll(`/users?$top=999&$select=${K.USER_SELECT}`);
    return K.json(context, 200, users.map(u => ({ id: u.id, userType: K.text(u.userType), ...K.fromUser(u) })));
  } catch (e) { return K.fail(context, "kontakter-entra", e); }
};

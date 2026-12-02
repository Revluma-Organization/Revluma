/* Shared password rule check for the auth pages. */
// Mirrors Backend/src/utils/passwordPolicy.js: 8 to 128 chars, upper, lower, number, any symbol
window.RV_PW_RULES = {
  length: (v) => v.length >= 8 && v.length <= 128,
  upper: (v) => /[A-Z]/.test(v),
  lower: (v) => /[a-z]/.test(v),
  number: (v) => /\d/.test(v),
  symbol: (v) => /[^A-Za-z0-9]/.test(v),
};
window.checkPasswordRules = function checkPasswordRules(value, list) {
  let ok = true;
  Object.keys(window.RV_PW_RULES).forEach((key) => {
    const pass = window.RV_PW_RULES[key](value);
    ok = ok && pass;
    const li = list && list.querySelector('[data-rule="' + key + '"]');
    if (li) li.classList.toggle('ok', pass);
  });
  return ok;
};

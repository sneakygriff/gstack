// Pinned sensitive-path samples for autobuilder-unit.js (1 = sensitive, 0 = not, -1 = reported only: an accepted
// over-match). Library: runClassifierSamples(scriptPath) -> { total, bad, lines }. CLI: node classifier-samples.mjs [script]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadScript, DEFAULT_SCRIPT } from './lib.mjs'
// The narrowed defaults: a folder called admin, a UI component or a test file alone is light; what is behind it is not.
const NARROWED = {
  'app/admin/orders/[id]/order-actions.tsx': 0, 'app/admin/day/page-header.tsx': 0, 'app/admin/day/page.test.tsx': 0, 'app/shop/page.tsx': 0, 'app/admin/day/day-drag.ts': 0, 'lib/admin/block-labels.ts': 0, 'e2e-admin/helpers.ts': 0,
  'src/auth/session.test.ts': 0, 'app/api/orders/route.test.ts': 0, 'lib/pricing.spec.ts': 0, 'e2e-admin/01-board.spec.ts': 0,
  'src/auth/latest.ts': 1, 'src/auth/test-login.ts': 1, 'src/auth.test/store.ts': 1, 'src/auth/session.test.fixtures.ts': 1, // not test files
  // who may do what under admin/ counts in a component too; writes count in code, not in a dialog that only calls them
  'app/admin/_components/guard.tsx': 1, 'lib/admin/access.tsx': 1, 'app/admin/staff/staff-form.tsx': 1, 'app/admin/users/user-row.jsx': 1,
  'lib/admin/booking-delete.ts': 1, 'lib/admin/update-order.ts': 1, 'lib/admin/exportOrders.ts': 1, 'lib/admin/grant-seat.ts': 1, 'lib/admin/cancel-order.ts': 1, 'lib/admin/merge-people.ts': 1,
  'lib/admin/edit-order.ts': 1, 'lib/admin/remove-seat.ts': 1, 'lib/admin/save-order.ts': 1, 'lib/admin/approve-order.ts': 1, 'lib/admin/revoke-seat.ts': 1, 'lib/admin/impersonate.ts': 1, 'lib/admin/import-orders.ts': 1, 'lib/admin/editor-state.ts': 0,
  'app/admin/orders/delete-dialog.tsx': 0, 'app/admin/orders/create-dialog.tsx': 0, 'lib/admin/block-labels.ts': 0, 'lib/admin/important-dates.ts': 0,
  // server actions by any usual name; a UI file called *-actions.tsx is a row of buttons
  'app/shop/order-actions.ts': 1, 'app/shop/orderActions.ts': 1, 'app/shop/action.mts': 1, 'app/shop/actions.tsx': 1, 'lib/transactions-view.ts': 0, 'lib/reactions.ts': 0,
  'app/routes/admin/keys.test.ts': 1, 'routes/login.spec.ts': 1,
  'pages/api/orders.test.ts': 1, 'src/pages/admin/keys.spec.tsx': 1, // a pages/ router serves every file, whatever its name
  'app/admin/page.tsx': 1, 'app/admin/orders/[id]/page.tsx': 1, 'app/admin/day/template.tsx': 1, 'app/admin/day/layout.tsx': 1, 'app/admin/layout.tsx': 1, 'src/proxy.ts': 1, 'src/middleware.ts': 1, 'lib/requireAdmin.ts': 1, 'lib/is-admin.ts': 1, 'lib/admin/staff.ts': 1, 'lib/admin/page-gates.ts': 1, 'lib/admin/pageGuard.ts': 1, 'lib/admin/scoped-route.ts': 1, 'lib/admin/bearer.ts': 1, 'lib/admin/users/list.ts': 1, 'lib/admin/access.ts': 1, 'lib/admin/catalog-write.ts': 1, 'lib/admin/createOrder.ts': 1,
  'app/admin/orders/actions.ts': 1, 'src/actions/save.ts': 1, 'app/api/orders/route.ts': 1, 'app/feed/route.ts': 1, 'src/webhooks/shop.ts': 1, 'jobs/cron/nightly.sh': 1,
  // money and prices: sensitive under admin/ only (the user's choice); payment, billing and checkout names count everywhere
  'lib/admin/pricing.ts': 1, 'lib/admin/unitPrice.ts': 1, 'lib/admin/invoices/send.ts': 1, 'lib/admin/refundOrder.ts': 1, 'lib/admin/discounts.ts': 1, 'lib/admin/voucher-redeem.ts': 1, 'lib/admin/giftCard.ts': 1, 'lib/admin/rates/load.ts': 1, 'lib/admin/vat.ts': 1, 'lib/admin/tax.ts': 1, 'lib/admin/fees.ts': 1, 'lib/admin/money.ts': 1, 'lib/admin/quote.ts': 1, 'lib/admin/order-total.ts': 1, 'lib/admin/deposit.ts': 1, 'lib/admin/ledger.ts': 1, 'lib/admin/coupon.ts': 1, 'lib/admin/currency.ts': 1, 'lib/admin/payouts.ts': 1, 'lib/admin/balance.ts': 1,
  'lib/pricing.ts': 0, 'lib/unitPrice.ts': 0, 'lib/invoices/send.ts': 0, 'lib/refundOrder.ts': 0, 'lib/discounts.ts': 0, 'lib/voucher-redeem.ts': 0, 'lib/giftCard.ts': 0, 'lib/rates/load.ts': 0, 'lib/vat.ts': 0, 'lib/tax.ts': 0, 'lib/fees.ts': 0, 'lib/money.ts': 0, 'lib/quote.ts': 0, 'lib/order-total.ts': 0, 'lib/deposit.ts': 0, 'lib/ledger.ts': 0, 'lib/coupon.ts': 0, 'lib/currency.ts': 0, 'lib/payouts.ts': 0, 'lib/balance.ts': 0,
  'app/(admin)/invoices/refund.ts': 1, 'app/(admin)/orders/page.tsx': 1, 'app/(admin)/users/row.tsx': 1, 'app/(auth)/form.tsx': 1, 'app/(admin)/day/board.tsx': 0, 'app/(shop)/price.ts': 0, // route groups
  'lib/payment.ts': 1, 'lib/billing.ts': 1, 'lib/checkout/total.ts': 1, 'app/api/rates/route.ts': 1, 'lib/customers.ts': 1, 'lib/badminton/price.ts': 0,
  'components/PriceTag.tsx': 0, 'app/admin/invoice-summary.tsx': 0, 'styles/price.css': 0, 'docs/pricing.md': 0, // shown, not computed
  'components/PaymentForm.tsx': 1, 'app/admin/gdpr/panel.tsx': 1, 'components/ConsentToggle.tsx': 1,
  'lib/privacy.ts': 1, 'lib/anonymize.ts': 1, 'lib/sar-export.ts': 1, 'lib/customerLookup.ts': 1, 'db/seed.sql': 1, 'prisma/schema.prisma': 1, 'db/migrations/001.ts': 1,
  'lib/feedback.ts': 0, 'lib/taxonomy.ts': 0, 'lib/generate.ts': 0, 'lib/sarcasm.ts': 0, 'lib/rating.ts': 0, 'src/administer.ts': -1,
}
export const CLASSIFIER_SAMPLES = { 'src/login.ts': 1, 'src/log-in.tsx': 1, 'src/LoginForm.tsx': 1, 'src/signin.ts': 1, 'src/SignUpPage.tsx': 1, 'src/signupFlow.ts': 1, 'lib/password.ts': 1, 'lib/passwords/reset.ts': 1, 'lib/passwd.ts': 1, 'lib/credential.ts': 1, 'lib/credentialsStore.ts': 1, 'lib/token.ts': 1, 'lib/refreshTokens.ts': 1, 'lib/jwtVerify.ts': 1, 'lib/oidc.ts': 1, 'lib/samlProvider.ts': 1, 'lib/SSOCallback.ts': 1, 'lib/cookie.ts': 1, 'lib/cookies.ts': 1, 'mw/csrf.ts': 1, 'mw/xsrfGuard.ts': 1, 'mw/cors.ts': 1, 'lib/role.ts': 1, 'lib/userRoles.ts': 1, 'lib/privileges.ts': 1, 'lib/key.ts': 1, 'lib/apiKeys.ts': 1, 'tls/cert.pem': 1, 'lib/certs.ts': 1, 'lib/tlsConfig.ts': 1, 'lib/SSLContext.ts': 1, 'src/ACLs.ts': 1, 'src/RBACs.ts': 1, 'src/userACLs.ts': 1, 'src/HTTPAuthHandler.ts': 1, 'src/APIPermissions.ts': 1, 'src/OAuth2Client.ts': 1, 'src/XMLPaymentParser.ts': 1, 'src/userSession.ts': 1, 'src/author.ts': 0, 'docs/author.md': 0, 'src/authors/x.ts': 0, 'src/coauthor.tsx': 0, 'src/AuthorCard.tsx': 0, 'src/HTMLParser.ts': 0, 'src/oracle.ts': 0, 'src/console.ts': 0, 'src/userSignIn.ts': 1, 'src/userSignUp.ts': 1, 'src/userLogIn.ts': 1, 'src/logging.ts': -1, 'src/keyboard.ts': -1, 'src/tokenizer.ts': -1, ...NARROWED }
export function runClassifierSamples(scriptPath = DEFAULT_SCRIPT) {
  const { src: s } = loadScript(scriptPath)
  // the default classifier exactly as the script builds it; pathSecret (credential-shaped names) has its own scenarios
  const cut = (from, to) => { const i = s.indexOf(from), j = s.indexOf(to, i); if (i < 0 || j < 0) throw new Error(`classifier source not found: ${from}`); return s.slice(i, j) }
  const sensitiveFiles = new Function('A', 'arr', 'pathSecret', `${cut('function globToRe', '\n// ---')}\n${cut('const SENSITIVE_TOKEN_RE', '\n// prose = ')}\nreturn sensitiveFiles`)({}, v => (Array.isArray(v) ? v : []), () => false)
  const lines = []
  let bad = 0
  for (const [f, e] of Object.entries(CLASSIFIER_SAMPLES)) {
    const g = sensitiveFiles([f]).length
    const ok = e < 0 || g === e
    if (!ok) bad++
    lines.push(`${ok ? 'PASS' : 'FAIL'} ${g ? 'SENS' : '    '} ${f}${e < 0 ? ' (reported only)' : ''}`)
  }
  return { total: Object.keys(CLASSIFIER_SAMPLES).length, bad, lines }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = runClassifierSamples(process.argv[2] || DEFAULT_SCRIPT)
  for (const l of r.lines) console.log(l)
  console.log(`${r.total - r.bad}/${r.total} as expected`)
  process.exitCode = r.bad ? 1 : 0
}

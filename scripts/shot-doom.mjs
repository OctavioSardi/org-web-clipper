// Screenshot the live Doom frame through the xpra HTML5 client (box test helper).
// Usage: node scripts/shot-doom.mjs OUT.png [elisp-form-to-run-first]
import { readXpraPassword, runDoomSequence, sanitizeError, withXpraPage } from './xpra-doom.mjs';

const out = process.argv[2];
const form = process.argv[3] || '';
const password = readXpraPassword();

try {
  await withXpraPage(
    (page, pw) => runDoomSequence(page, {
      password: pw,
      waitMs: 5000,
      form,
      afterFormWaitMs: 2500,
      shotPath: out,
    }),
    { password },
  );
} catch (err) {
  console.error('[shot-doom]', sanitizeError(err, password).message);
  process.exit(1);
}

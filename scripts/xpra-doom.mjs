import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_XPRA_PORT = 14500;
export const DEFAULT_XPRA_HOST = '127.0.0.1';
export const DEFAULT_XPRA_AUTH_FILE = path.join(os.homedir(), '.config', 'xpra', 'tcp-auth');

/**
 * Build a password-free xpra HTML5 client URL.
 */
export function buildXpraUrl({
  host = DEFAULT_XPRA_HOST,
  port = process.env.XPRA_PORT || DEFAULT_XPRA_PORT,
  encoding = 'rgb',
} = {}) {
  const url = new URL(`http://${host}:${port}/index.html`);
  url.searchParams.set('encoding', encoding);
  url.searchParams.set('offscreen', 'false');
  url.searchParams.set('floating_menu', 'false');
  url.searchParams.set('autohide', 'true');
  url.searchParams.set('sound', 'false');
  return url.toString();
}

/**
 * Redact raw secrets, URL-encoded secrets, and any password=... query parameters.
 */
export function redactSecrets(text, secret) {
  let out = String(text ?? '');
  out = out.replace(/password=[^&\s"'`)]+/gi, 'password=[REDACTED]');
  if (secret) {
    const candidates = [String(secret), encodeURIComponent(String(secret))];
    for (const candidate of candidates) {
      if (candidate) {
        out = out.split(candidate).join('[REDACTED]');
      }
    }
  }
  return out;
}

/**
 * Return a new Error with secrets redacted from both message and stack.
 */
export function sanitizeError(err, secret) {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const safeErr = new Error(redactSecrets(rawMsg, secret));
  if (err instanceof Error && err.stack) {
    safeErr.stack = redactSecrets(err.stack, secret);
  }
  return safeErr;
}

/**
 * Read the xpra TCP auth password from disk.
 */
export function readXpraPassword(authFile = process.env.XPRA_AUTH_FILE || DEFAULT_XPRA_AUTH_FILE) {
  return fs.readFileSync(authFile, 'utf8').trim();
}

/**
 * Connect a Playwright page to the xpra HTML5 client without putting the password in the URL.
 * Injects the password via sessionStorage before navigation and falls back to the password input if shown.
 */
export async function connectXpra(
  page,
  {
    host = DEFAULT_XPRA_HOST,
    port = process.env.XPRA_PORT || DEFAULT_XPRA_PORT,
    password = readXpraPassword(),
    waitMs = 4000,
    encoding = 'rgb',
  } = {},
) {
  const url = buildXpraUrl({ host, port, encoding });
  try {
    await page.addInitScript((pw) => {
      try {
        window.sessionStorage.setItem('password', pw);
      } catch (_) {}
    }, password);
    await page.goto(url);
    const pwInput = page.locator('input[type="password"], input#password').first();
    if (await pwInput.isVisible().catch(() => false)) {
      await pwInput.fill(password);
      await pwInput.press('Enter');
    }
    if (waitMs > 0) {
      await page.waitForTimeout(waitMs);
    }
    return url;
  } catch (err) {
    throw sanitizeError(err, password);
  }
}

/**
 * Run a Doom xpra sequence on a Playwright page: connect, optionally eval elisp,
 * optionally press a key, and optionally capture a screenshot.
 * Screenshot failures are isolated so they never prevent or fail key delivery.
 */
export async function runDoomSequence(
  page,
  {
    host = DEFAULT_XPRA_HOST,
    port = process.env.XPRA_PORT || DEFAULT_XPRA_PORT,
    password = readXpraPassword(),
    waitMs = 4000,
    form = '',
    afterFormWaitMs = 2000,
    key = '',
    afterKeyWaitMs = 1500,
    shotPath = '',
    evalElisp = (f) => execFileSync('emacsclient', ['--eval', f], { encoding: 'utf8', timeout: 5000 }).trim(),
  } = {},
) {
  await connectXpra(page, { host, port, password, waitMs });

  const result = {
    keySent: false,
    screenshotOk: false,
    screenshotError: null,
  };

  try {
    if (form) {
      evalElisp(form);
      if (afterFormWaitMs > 0) {
        await page.waitForTimeout(afterFormWaitMs);
      }
    }
    if (key) {
      await page.keyboard.press(key);
      result.keySent = true;
      if (afterKeyWaitMs > 0) {
        await page.waitForTimeout(afterKeyWaitMs);
      }
    }
  } catch (err) {
    throw sanitizeError(err, password);
  }

  if (shotPath) {
    try {
      await page.screenshot({ path: shotPath });
      result.screenshotOk = true;
    } catch (err) {
      result.screenshotError = redactSecrets(err instanceof Error ? err.message : String(err), password);
    }
  }

  return result;
}

/**
 * Launch a headless Chromium browser, run fn(page, password), and always close the browser.
 */
export async function withXpraPage(fn, { viewport = { width: 1400, height: 860 }, password = readXpraPassword() } = {}) {
  const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage({ viewport });
    return await fn(page, password);
  } catch (err) {
    throw sanitizeError(err, password);
  } finally {
    await browser.close().catch(() => {});
  }
}

function parseCliArgs(argv) {
  const opts = { key: '', shotPath: '', form: '' };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--key' && i + 1 < argv.length) {
      opts.key = argv[++i];
    } else if (a === '--shot' && i + 1 < argv.length) {
      opts.shotPath = argv[++i];
    } else if (a === '--form' && i + 1 < argv.length) {
      opts.form = argv[++i];
    } else {
      positional.push(a);
    }
  }
  const cmd = positional[0];
  if (cmd === 'key') {
    opts.key = opts.key || positional[1] || '';
  } else if (cmd === 'shot') {
    opts.shotPath = opts.shotPath || positional[1] || '';
    opts.form = opts.form || positional[2] || '';
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const password = readXpraPassword();
  try {
    const res = await withXpraPage(
      (page, pw) => runDoomSequence(page, { ...opts, password: pw }),
      { password },
    );
    if (opts.shotPath && !res.screenshotOk && res.screenshotError) {
      console.error('[xpra-doom] screenshot warning:', res.screenshotError);
    }
  } catch (err) {
    console.error('[xpra-doom]', sanitizeError(err, password).message);
    process.exitCode = 1;
  }
}

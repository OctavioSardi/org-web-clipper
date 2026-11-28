// Screenshot the live Doom frame through the xpra HTML5 client (box test helper).
// Usage: node scripts/shot-doom.mjs OUT.png [elisp-form-to-run-first]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const out = process.argv[2];
const pw = fs.readFileSync(os.homedir() + '/.config/xpra/tcp-auth', 'utf8').trim();
const port = process.env.XPRA_PORT || '14500';
const b = await chromium.launch({ channel: 'chromium', headless: true });
const p = await b.newPage({ viewport: { width: 1400, height: 860 } });
await p.goto(`http://127.0.0.1:${port}/index.html?password=${encodeURIComponent(pw)}&encoding=rgb&offscreen=false&floating_menu=false&autohide=true&sound=false`);
await p.waitForTimeout(5000);
if (process.argv[3]) { execFileSync('emacsclient', ['--eval', process.argv[3]]); await p.waitForTimeout(2500); }
await p.screenshot({ path: out });
await b.close();

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const PROFILE_DIR = resolve(__dirname, '.browser-profile');

// --auto mode: no stdin prompts, so the script can run from a non-interactive shell
const LOGIN_URL_PATTERN = /login\.microsoftonline\.com|login\.live\.com|\/_#\/login/i;
const AUTO_READY_TIMEOUT_MS = 180_000;
const WRAPPER_SELECTOR = '[data-testid="transcript-list-wrapper"]';

const FILLER_PATTERN = /^(う+ん+。?|は+い+。?|え+ー*。?|あの*。?|そうですね。?|なるほど。?|ですね。?|ですよね。?|そうですよね。?)$/;

const SCRAPE_SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const wrapper = document.querySelector('[data-testid="transcript-list-wrapper"]');
  if (!wrapper) throw new Error('transcript-list-wrapper not found');

  const scroller =
    wrapper.scrollHeight > wrapper.clientHeight
      ? wrapper
      : [...wrapper.querySelectorAll('*')].find(
          el => el.scrollHeight > el.clientHeight + 20
        ) || wrapper;

  const lines = [];
  const seenRecent = new Set();

  let lastScrollTop = -1;
  let stagnant = 0;

  function collectVisibleText() {
    const elements = wrapper.querySelectorAll('*');
    const batch = [];
    for (const el of elements) {
      const text = (el.innerText || '').trim();
      if (!text) continue;
      const normalized = text.replace(/\\s+/g, ' ').trim();
      if (!seenRecent.has(normalized)) {
        batch.push(text);
        seenRecent.add(normalized);
      }
    }
    if (seenRecent.size > 2000) {
      const recentLines = lines.slice(-500).map(t => t.replace(/\\s+/g, ' ').trim());
      seenRecent.clear();
      for (const t of recentLines) seenRecent.add(t);
    }
    if (batch.length) lines.push(...batch);
  }

  collectVisibleText();

  for (let i = 0; i < 400; i++) {
    scroller.scrollTop += Math.max(250, Math.floor(scroller.clientHeight * 0.8));
    await sleep(500);
    collectVisibleText();
    if (scroller.scrollTop === lastScrollTop) {
      stagnant++;
      if (stagnant >= 6) break;
    } else {
      stagnant = 0;
      lastScrollTop = scroller.scrollTop;
    }
  }

  return lines.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
})()
`;

// matches speaker/timestamp header lines like "[Org] Name 5 分間 49 秒間" or "00:05:49"
const SPEAKER_HEADER_PATTERN = /\d+\s*分間?\s*\d+\s*秒間?|\d{1,2}:\d{2}(:\d{2})?/;

function cleanTranscript(raw) {
  const seen = new Set();
  const lines = [];

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (FILLER_PATTERN.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    lines.push(trimmed);
  }

  // remove speaker header lines that have no speech content before the next header (or end)
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const isHeader = SPEAKER_HEADER_PATTERN.test(lines[i]);
    const nextIsHeaderOrEnd = i + 1 >= lines.length || SPEAKER_HEADER_PATTERN.test(lines[i + 1]);
    if (isHeader && nextIsHeaderOrEnd) continue;
    result.push(lines[i]);
  }

  return result.join('\n');
}

async function openTranscriptPanel(page, { quiet = false } = {}) {
  // look for the transcript button or "..." menu
  const selectors = [
    '[data-testid="transcript-button"]',
    '[aria-label*="transcript" i]',
    '[aria-label*="トランスクリプト"]',
    '[title*="transcript" i]',
    '[title*="トランスクリプト"]',
  ];

  for (const sel of selectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
      await el.click();
      if (!quiet) console.log(`Clicked transcript button: ${sel}`);
      return true;
    }
  }
  return false;
}

// Poll until the transcript panel is usable. Returns 'ready' | 'login' | 'panel'.
// The browser stays visible, so a human can still sign in during the wait window.
async function waitForAutoReady(page) {
  const deadline = Date.now() + AUTO_READY_TIMEOUT_MS;
  let lastSeenLogin = false;

  while (Date.now() < deadline) {
    const wrapper = page.locator(WRAPPER_SELECTOR).first();
    if (await wrapper.isVisible({ timeout: 1000 }).catch(() => false)) return 'ready';

    if (LOGIN_URL_PATTERN.test(page.url())) {
      lastSeenLogin = true;
      console.log('Waiting for sign-in to complete...');
    } else {
      lastSeenLogin = false;
      if (await openTranscriptPanel(page, { quiet: true }).catch(() => false)) {
        const ok = await page
          .waitForSelector(WRAPPER_SELECTOR, { timeout: 15_000 })
          .then(() => true)
          .catch(() => false);
        if (ok) return 'ready';
      }
    }

    await page.waitForTimeout(2000);
  }

  return lastSeenLogin ? 'login' : 'panel';
}

function newestNonBlankPage(browser) {
  const pages = browser.pages().filter(p => {
    const u = p.url();
    return u && u !== 'about:blank';
  });
  return pages.length ? pages[pages.length - 1] : null;
}

// Teams can return non-2xx or abort during redirects, so a failed goto is not
// necessarily fatal — but we must end up on a real page. Teams also sometimes
// opens the content in a new tab, leaving the original one on about:blank.
// Returns the page to keep working with, or null if navigation truly failed.
async function navigate(browser, page, url) {
  for (const waitUntil of ['commit', 'domcontentloaded']) {
    try {
      await page.goto(url, { waitUntil, timeout: 60_000 });
    } catch (err) {
      console.warn(`goto(${waitUntil}) failed: ${err.message.split('\n')[0]}`);
    }

    // give client-side redirects a moment to take effect
    await page.waitForTimeout(3000);

    if (page.url() !== 'about:blank') {
      console.log(`Landed on: ${page.url()}`);
      return page;
    }

    const other = newestNonBlankPage(browser);
    if (other) {
      console.log(`Content opened in another tab: ${other.url()}`);
      await other.bringToFront().catch(() => {});
      return other;
    }

    console.warn(`Still on about:blank after waitUntil=${waitUntil}. Retrying...`);
  }

  console.error('NAVIGATION_FAILED');
  console.error('The page stayed on about:blank. Likely causes:');
  console.error('  - the URL is a meeting-join / msteams: link, not a recording page URL');
  console.error('  - the URL was not quoted in the shell, so it got truncated at & or ?');
  console.error(`  - received URL: ${url}`);
  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  const auto = argv.includes('--auto');
  const url = argv.find(a => /^https?:\/\//i.test(a));
  if (!url) {
    console.error('Usage: node index.js [--auto] "<Teams recording URL>"');
    if (argv.length) {
      console.error(`No http(s) URL found in arguments: ${JSON.stringify(argv)}`);
      console.error('The flag is "--auto" with no space — "-- auto" is parsed as two arguments.');
    }
    process.exit(1);
  }

  const unknown = argv.filter(a => a !== url && a !== '--auto');
  if (unknown.length) {
    console.warn(`Ignoring unrecognised arguments: ${unknown.join(' ')}`);
  }

  console.log('Launching browser...');
  const browser = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    args: ['--start-maximized'],
  }).catch(err => {
    if (/ProcessSingleton/i.test(err.message)) {
      console.error('PROFILE_IN_USE');
      console.error('Another Chromium is still using .browser-profile.');
      console.error('Close that window (or: pkill -f browser-profile) and retry.');
      process.exit(5);
    }
    throw err;
  });

  let page = browser.pages()[0] ?? await browser.newPage();
  await page.bringToFront().catch(() => {});

  console.log(`Opening URL: ${url}`);
  const active = await navigate(browser, page, url);
  if (!active) {
    if (auto) {
      await browser.close();
      process.exit(4);
    }
    console.warn('Navigate to the recording manually in the browser window, then continue.');
  } else {
    page = active;
  }

  if (auto) {
    console.log('Auto mode: waiting for the transcript panel (up to 180s)...');
    const state = await waitForAutoReady(page);
    if (state !== 'ready') {
      console.error(state === 'login' ? 'LOGIN_REQUIRED' : 'PANEL_NOT_FOUND');
      await browser.close();
      process.exit(state === 'login' ? 2 : 3);
    }
  } else {
    // allow manual login if not already authenticated
    console.log('Page loaded. If not logged in to Teams, please sign in manually.');
    console.log('Press Enter when ready...');
    await waitForEnter();

    // open transcript panel
    const opened = await openTranscriptPanel(page);
    if (!opened) {
      console.warn('Transcript button not found automatically. Please open it manually and press Enter...');
      await waitForEnter();
    } else {
      // wait for the panel to appear
      await page.waitForSelector(WRAPPER_SELECTOR, { timeout: 15_000 })
        .catch(() => {
          console.warn('transcript-list-wrapper not visible yet. Open the panel and press Enter...');
          return waitForEnter();
        });
    }
  }

  console.log('Collecting transcript...');
  const raw = await page.evaluate(SCRAPE_SCRIPT);

  console.log('Cleaning transcript...');
  const cleaned = cleanTranscript(raw);

  const meetingTitle = await page.evaluate(() => {
    const selectors = [
      '[data-testid="meeting-title"]',
      '[aria-label*="meeting" i]',
      '.meeting-title',
      'h1',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el?.textContent?.trim()) return el.textContent.trim();
    }
    return document.title.replace(/\s*[-|].*$/, '').trim() || 'teams-transcript';
  });

  const meetingDateSuffix = await page.evaluate(() => {
    const el = document.querySelector('[data-automationid="aboutVideoBasicInfoDate"]');
    const text = el?.textContent?.trim();
    if (!text) return null;
    const m = text.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (!m) return null;
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }) ?? new Date().toISOString().slice(0, 10);

  const safeTitle = meetingTitle.replace(/[/\\:*?"<>|]/g, '_');
  const transcriptDir = resolve(__dirname, 'transcript');
  mkdirSync(transcriptDir, { recursive: true });
  const outPath = resolve(transcriptDir, `${safeTitle}_${meetingDateSuffix}.txt`);
  writeFileSync(outPath, cleaned, 'utf-8');
  console.log(`Saved: ${outPath}  (${cleaned.length} chars)`);

  await browser.close();
}

function waitForEnter() {
  return new Promise(resolve => {
    process.stdin.resume();
    process.stdin.setEncoding('utf-8');
    process.stdin.once('data', () => {
      process.stdin.pause();
      resolve();
    });
  });
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

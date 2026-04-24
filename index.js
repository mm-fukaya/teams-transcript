import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const PROFILE_DIR = resolve(__dirname, '.browser-profile');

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

async function openTranscriptPanel(page) {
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
      console.log(`Clicked transcript button: ${sel}`);
      return true;
    }
  }
  return false;
}

async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: node index.js <Teams meeting URL>');
    process.exit(1);
  }

  console.log('Launching browser...');
  const browser = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    args: ['--start-maximized'],
  });

  const page = browser.pages()[0] ?? await browser.newPage();

  console.log(`Opening URL: ${url}`);
  await page.goto(url, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {
    // Teams may return non-2xx during redirects — ignore and continue
  });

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
    await page.waitForSelector('[data-testid="transcript-list-wrapper"]', { timeout: 15_000 })
      .catch(() => {
        console.warn('transcript-list-wrapper not visible yet. Open the panel and press Enter...');
        return waitForEnter();
      });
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

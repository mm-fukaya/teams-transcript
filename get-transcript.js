(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const wrapper = document.querySelector('[data-testid="transcript-list-wrapper"]');
  if (!wrapper) {
    console.log('transcript-list-wrapper not found. Please open the transcript panel before running this script.');
    return;
  }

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

      const normalized = text.replace(/\s+/g, ' ').trim();

      // skip duplicates seen in the recent window
      if (!seenRecent.has(normalized)) {
        batch.push(text);
        seenRecent.add(normalized);
      }
    }

    // trim the recent cache to avoid unbounded growth
    if (seenRecent.size > 2000) {
      const recentLines = lines.slice(-500).map(t => t.replace(/\s+/g, ' ').trim());
      seenRecent.clear();
      for (const t of recentLines) seenRecent.add(t);
    }

    if (batch.length) {
      lines.push(...batch);
    }
  }

  // collect initially visible text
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

  const text = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'teams-transcript.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  console.log(`Saved teams-transcript.txt  (${text.length} chars)`);
})();

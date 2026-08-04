# Teams Transcript Extractor

Automates extracting transcripts from Microsoft Teams meeting recordings via the web browser. Pass a meeting URL and the script scrolls through the transcript panel, collects all text, removes filler words and duplicate lines, and saves a clean `.txt` file.

## Requirements

- [Node.js](https://nodejs.org/) v18 or later
- [npm](https://www.npmjs.com/)
- A Microsoft Teams account with access to the target meeting recording

## Installation

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/teams-transcript.git
cd teams-transcript

# 2. Install dependencies
npm install

# 3. Install Playwright's Chromium browser
npx playwright install chromium
```

## Usage

```bash
node index.js [--auto] "<recording page URL>"
```

**Example:**

```bash
node index.js "https://mmmacromill-my.sharepoint.com/personal/.../stream.aspx?id=..."
```

Pass the **recording page URL** — the SharePoint / Stream page where the recording plays.
A `https://teams.microsoft.com/l/meetup-join/...` link is a meeting *join* link and will not work.

> **Always wrap the URL in double quotes.** Teams and SharePoint URLs contain `&` and `?`,
> so an unquoted URL gets truncated by the shell.

### Modes

| Mode | Command | Behaviour |
|---|---|---|
| Interactive (default) | `node index.js "<URL>"` | Pauses for **Enter** so you can sign in and open the transcript panel by hand |
| Automatic | `node index.js --auto "<URL>"` | Never reads stdin. Polls for the transcript panel for up to 180 seconds, then exits with a status code. Use this from scripts, cron, or any non-interactive shell |

The flag is `--auto` with **no space**. Writing `-- auto` makes the shell pass two separate
arguments, and the script will refuse to start.

The browser window stays visible in both modes, so you can still sign in manually during the
180-second window in `--auto` mode.

### Step-by-step flow

1. **Browser launches** — A visible Chromium window opens and navigates to the recording URL.
   The landed URL is printed as `Landed on: ...`. If Teams opens the content in a new tab, the
   script follows it.

2. **Sign in if needed** — On the first run, you will need to log in to Microsoft Teams manually in the browser window. After signing in, return to the terminal and **press Enter** to continue.  
   On subsequent runs, the browser reuses the saved profile (`.browser-profile/`) so login is not required again.  
   In `--auto` mode there is no Enter prompt — sign in within 180 seconds and the script continues on its own.

3. **Transcript panel opens automatically** — The script tries to find and click the transcript button. If it cannot be detected, you will see a warning in the terminal:
   ```
   Transcript button not found automatically. Please open it manually and press Enter...
   ```
   In that case, open the transcript panel in the browser manually, then press Enter.  
   In `--auto` mode the script retries the button every 2 seconds instead, and gives up with
   `PANEL_NOT_FOUND` once the 180-second window expires.

4. **Collection** — The script scrolls through the entire transcript panel, collecting all visible text. This may take a few minutes depending on the length of the meeting.

5. **Cleaning** — The collected text is automatically cleaned:
   - Duplicate lines are removed
   - Japanese filler words and backchannels (e.g. *うん*, *はい*, *えー*, *あのー*, *そうですね*) are removed
   - Speaker header lines with no speech content are removed

6. **Output** — The cleaned transcript is saved to:
   ```
   transcript/<Meeting Title>_<YYYY-MM-DD>.txt
   ```
   The meeting title is extracted from the page. The date is read from the `aboutVideoBasicInfoDate` element on the Teams page; if not found, the current date is used as a fallback.

## Output example

```
transcript/
└── Weekly Sync_2026-03-18.txt
```

## Exit codes

Relevant mainly for `--auto` mode, where there is no one at the keyboard to react to a prompt.
Each failure prints a machine-readable token on stderr followed by an explanation.

| Code | Token | Meaning |
|---|---|---|
| 0 | — | Success. The output path is printed as `Saved: <path>  (N chars)` |
| 1 | — | Bad arguments — no `http(s)` URL was found |
| 2 | `LOGIN_REQUIRED` | Still sitting on a Microsoft sign-in page when the wait window expired |
| 3 | `PANEL_NOT_FOUND` | The transcript panel never appeared |
| 4 | `NAVIGATION_FAILED` | The page stayed on `about:blank` |
| 5 | `PROFILE_IN_USE` | Another Chromium still holds `.browser-profile/` |

## Troubleshooting

**The browser opens but stays on `about:blank`**

Check the argument spelling first. `-- auto` (with a space) is parsed as two arguments, which
means the script runs in interactive mode *and* treats the string `auto` as the URL. Since the
fix, this case is rejected before the browser launches:

```
No http(s) URL found in arguments: ["--","auto"]
The flag is "--auto" with no space — "-- auto" is parsed as two arguments.
```

Otherwise, read the `goto(...) failed: ...` line — the underlying navigation error is printed
rather than swallowed. The script retries once with a different wait strategy and also checks
whether the content opened in another tab before giving up.

**`PROFILE_IN_USE` / ProcessSingleton error**

A Chromium from an earlier run is still holding the profile directory. Close that window, or:

```bash
pkill -f browser-profile
```

Prefer closing the window normally — killing the process can lose cookies that have not been
flushed to disk yet, which means signing in again.

**The transcript file is suspiciously small**

The scroll collector stops after 6 consecutive scrolls with no movement. If the panel had not
finished loading, you can end up with only the first screenful. Re-run, or run without `--auto`
and open the panel yourself once it has fully rendered.

## Notes

- The `.browser-profile/` directory stores your browser session (cookies, login state). Do not share or commit this directory.
- The `transcript/` output directory is also excluded from git — manage output files separately.
- Teams may return non-2xx responses or abort requests during redirects. A failed `goto` is not treated as fatal — the script logs it and carries on as long as the page ends up somewhere other than `about:blank`.

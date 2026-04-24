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
node index.js "<Teams meeting URL>"
```

**Example:**

```bash
node index.js "https://teams.microsoft.com/l/meetup-join/..."
```

### Step-by-step flow

1. **Browser launches** — A visible Chromium window opens and navigates to the meeting URL.

2. **Sign in if needed** — On the first run, you will need to log in to Microsoft Teams manually in the browser window. After signing in, return to the terminal and **press Enter** to continue.  
   On subsequent runs, the browser reuses the saved profile (`.browser-profile/`) so login is not required again.

3. **Transcript panel opens automatically** — The script tries to find and click the transcript button. If it cannot be detected, you will see a warning in the terminal:
   ```
   Transcript button not found automatically. Please open it manually and press Enter...
   ```
   In that case, open the transcript panel in the browser manually, then press Enter.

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

## Notes

- The `.browser-profile/` directory stores your browser session (cookies, login state). Do not share or commit this directory.
- The `transcript/` output directory is also excluded from git — manage output files separately.
- If Teams redirects through a non-2xx response during navigation, the script ignores the error and continues, as this is normal Teams behaviour.

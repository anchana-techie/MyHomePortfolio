# MyHome — Anchana Prabakaran's portfolio

Live site: **https://anchana-techie.github.io/MyHomePortfolio/**

Two pieces work together:

| Piece | Where it runs | What it is |
|---|---|---|
| The website | GitHub Pages | `index.html` + `CSS_Files/` + `JSON_Files/` + images. Every section is drawn from a JSON file, so content changes never touch the HTML. |
| The chat assistant | Render (`https://myhome-zb8s.onrender.com`) | `main.py` — a FastAPI RAG backend: fastembed + FAISS for search, Groq for answers. |
| Content editor | Your browser | `admin/index.html` — edits the JSON files and uploads images straight into your local folder. |

```
Visitor's browser ──(GitHub Pages)──▶ index.html ──reads──▶ JSON_Files/*.json
        │
        └── chat widget ──POST /chat/stream──▶ Render: main.py
                                                 ├─ search data/portfolio.index (built from portfolio_content.json)
                                                 ├─ ask Groq with the matching chunks
                                                 └─ log the exchange ──▶ Google Sheet (apps_script/ChatLogger.gs)
```

## Pages and shareable links

Each page has its own address, so you can send someone straight to it:

| Page | Link |
|---|---|
| Home | `#home` |
| Experience (timeline) | `#experience` |
| Projects (work) | `#projects` |
| Personal Projects | `#personal-projects` |
| Skills | `#skills` |
| Education | `#education` |
| Achievements | `#achievements` |
| Beyond Work | `#beyond-work` |
| CSR | `#csr` |
| What's New | `#whats-new` |
| Resume (opens the viewer) | `#resume` |

For example: `https://anchana-techie.github.io/MyHomePortfolio/#projects`

## Live numbers — no more stale "2+ years"

Text in the JSON files (and in `portfolio_content.json`) can contain:

- `{years}` → whole years since October 2023, e.g. **3+**
- `{tenure}` → e.g. **3 yrs 2 mos**
- in `experience.json`, a timeline `duration` of `{auto}` is worked out from its `period`, e.g. `"Apr 2026 – Present"` → **8 mos**

The career start date lives in two places: `CAREER_START` near the top of the main script in `index.html`, and `CAREER_START` in `main.py`.

## Editing content (no code needed)

Open **`admin/index.html`** in Chrome or Edge (double-click it, or visit `…/MyHomePortfolio/admin/` on the live site) and click **Open my portfolio folder** — pick this folder. The browser remembers it next time.

- Every section has a page: Home, What's New, Achievements, Personal Projects, Experience, Work projects, Skills, Skills solar system, Education, Beyond Work, CSR and the chatbot's knowledge.
- Lists (projects, photos, steps, team members…) can be added to, reordered, duplicated and deleted.
- **Upload** next to any image copies the picture into the right folder (large photos are shrunk to 1600px) and fills in the path. Achievement photos go into `Achievements/<achievement-id>/`.
- **Quick add** buttons start a new achievement, personal project or What's New post.
- Saving a new achievement or personal project offers to post it to **What's New** too.
- **Raw JSON** shows the file as text for anything the form doesn't cover.
- Nothing leaves your computer: Save writes the JSON files in your folder. Commit and push to publish.

### Adding a future achievement
Quick add → **+ Achievement**, fill in placement, medal (`gold` winner · `silver` 1st runner-up · `bronze` 2nd runner-up · `star` other), title, dates, story, team and photos → **Save** → accept the What's New prompt → commit and push. Also add a short paragraph about it under **Chatbot knowledge** so the assistant can talk about it.


### Things that update themselves
- **Years of experience** — counted from October 2023 (`{years}`, `{tenure}`, `{auto}`).
- **Current role** — the timeline entry whose period ends in "Present" is current. `{role}` in text (homepage title, ID badge, Projects page) shows its title. When promoted: editor → Quick add → **+ New role / promotion**.
- **Certificates** — Home → certifications: each has `issuedDate` and `validUntil` (YYYY-MM-DD). The site shows **Active** until that date and **Expired** after it. The first active one is shown in the hero and on the ID badge.
- **"New" link on the homepage** — always the newest What's New item.
- **Achievements** — newest date first; with more than one, tabs appear to switch between them.
- **Skills solar system** — every skill card is a planet and its skills are moons; a new card joins the outer orbit by itself. Hover notes live in Skills solar system → Skill notes (the editor lists skills that still need one).

### Videos in the carousels

Education, Achievements (gallery), Beyond Work and CSR take videos wherever they take a photo:

- **Upload photo / video…** saves an `.mp4` (or `.webm`) into the same folder as the photos. Keep files small. The editor warns above 40 MB and refuses anything over 95 MB, because GitHub rejects files over 100 MB.
- **YouTube link…** / **Add YouTube link** takes a `youtube.com/watch?v=…`, `youtu.be/…` or `/shorts/…` link. Unlisted videos work, and this is the best choice for anything long.

On the site, a video plays muted (visitors can unmute it) and the carousel **stays on it until it finishes or someone clicks Next, Prev or a dot**. Photos still slide on their own. A video pauses when it's scrolled out of view or the visitor switches page or tab. In the Achievements "View full size" viewer, videos play large.

## The chat assistant

### What it knows
Everything it says comes from **`portfolio_content.json`** (a list of `{title, text}` chunks). When you change that file:

- **Easiest:** delete `data/portfolio.index` and `data/portfolio_meta.json` (or just don't commit them) and push. On startup `main.py` sees they're missing and rebuilds them.
- **Or locally:** `python ingest.py`, then commit the two files in `data/`.

### How an answer is made
1. Guard rails: messages are capped at 500 characters, only the last 4 question/answer pairs are kept, and each visitor IP is limited to 10 messages a minute and 60 an hour.
2. Contact questions (email / LinkedIn) are answered directly in Python, so the link is always exact.
3. The question is embedded locally (`BAAI/bge-small-en-v1.5`) and matched against the FAISS index; broad questions get 8 chunks, narrow ones 4.
4. Groq writes the answer (`openai/gpt-oss-120b` by default). `POST /chat/stream` streams it word by word; `POST /chat` returns it whole.

### Endpoints
| Endpoint | Use |
|---|---|
| `GET /` or `GET /health` | Health check. The website pings this on load to wake Render early. |
| `POST /chat/stream` | `{message, history}` → Server-Sent Events: `delta` pieces, then `done` with the final HTML. |
| `POST /chat` | Same input → `{reply, text}` in one go. |
| `GET /admin/chat-logs?key=ADMIN_KEY` | Download the CSV log (only covers the time since Render last restarted). |

### Environment variables on Render
| Name | Needed? | What it does |
|---|---|---|
| `GROQ_API_KEY` | yes | Groq key. `GROQ_API_KEY_2` / `_3` are tried if it fails. |
| `ADMIN_KEY` | optional | Protects `/admin/chat-logs`. |
| `LOG_SHEET_WEBHOOK_URL`, `LOG_SHEET_SECRET` | optional | Save every chat to a Google Sheet — see below. |
| `CHAT_MODEL` | optional | Use a different Groq model. |

Render start command: `uvicorn main:app --host 0.0.0.0 --port $PORT` (build: `pip install -r requirements.txt`).

### Keeping chat logs in a Google Sheet
Render's free tier wipes its disk on every restart, so the CSV log doesn't last. `apps_script/ChatLogger.gs` is a tiny Apps Script web app that appends each exchange to a sheet:

1. Create a Google Sheet → **Extensions → Apps Script** → paste `apps_script/ChatLogger.gs`.
2. **Project Settings → Script properties** → add `LOG_SECRET` = any long random text, and `SHEET_ID` = the sheet's ID (the part of its address between `/d/` and `/edit`).
3. **Deploy → New deployment → Web app**, execute as *Me*, access *Anyone* → copy the URL.
4. In Render → **Environment**, add `LOG_SHEET_WEBHOOK_URL` (the URL) and `LOG_SHEET_SECRET` (the same text). Render redeploys and rows start arriving in the `ChatLogs` tab.

### Running it locally
```bash
pip install -r requirements.txt
echo "GROQ_API_KEY=your_key" > .env
uvicorn main:app --reload
```
Open `index.html` with VS Code Live Server (port 5500) — on `localhost` the chat widget talks to `http://127.0.0.1:8000` automatically.

## Folder map

```
index.html                 the whole site (pages are shown/hidden in place)
CSS_Files/                 one stylesheet per section
JSON_Files/                content for every section
Images/ Carousel1/ CSR/ BeyondWork/ Documents/   pictures and the resume
main.py                    chat backend (Render)
ingest.py                  builds data/portfolio.index from portfolio_content.json
portfolio_content.json     what the chat assistant knows
apps_script/ChatLogger.gs  optional Google Sheet chat log
admin/                     content editor (open admin/index.html in Chrome or Edge)
Achievements/              photos for each achievement
requirements.txt           backend packages (Render)
```

## The opening

A phoenix rises out of fire and leaves through the top of frame, and what it leaves behind is the mark, her name and a line. `CSS_Files/intro.css` and `JS_Files/intro.js`, with the clips in `Animation/intro/`.

**Two films.** A portrait phone gets `phoenix_tall` (720x1280, 3.75s) and everything else gets `phoenix_intro` (1024x576, 2.83s), chosen by a `media` attribute on the `<source>` elements — no JavaScript, and a browser that ignores the attribute simply falls back to the landscape one. The landscape film is a quarter of the screen tall on a phone and cannot be cropped to fill it: at full spread the wings reach x=3..1020 of 1024, so they are already touching the frame edges. The portrait film fills the screen instead.

Because the two run almost a second apart, the beats are measured from whichever film is playing rather than written down: the card lands `LEAD` before the film ends and everything after follows at a fixed distance. That puts the opening at about 7.0s on a desktop and 8.0s on a phone.

`AFTER_CARD` is written as `920 + 2000` rather than a single number because the two parts mean different things. The name is not up when the card class goes on — it waits .22s and then takes .7s to arrive — so the 920 is the time it takes to land and the 2000 is how long it then stands still. Both devices get the same two seconds, measured on screen. If the opening needs shortening, `LEAD` is the lever: raising it starts the card while the bird is still clearing the frame and takes the same amount off both.

The portrait clip was generated at 360x640 and is upscaled with lanczos and a light unsharp, which beats what a browser does but cannot add detail; re-exporting that generation at 720x1280 and dropping it in would be a straight improvement, with nothing in the code to change. The original clip: (1024x576, 2.83s, 899KB as webm and 1.3MB as mp4, no audio track — a splash with sound would be blocked by the browser anyway).

**It is a curtain, not a gate.** The page renders behind it from the first byte; the overlay only sits on top. Every path out ends the same way, with the curtain gone: it plays once per tab session (`sessionStorage`), any key or click skips it, a Skip button appears after a second, anyone who has asked for less motion never sees it, and if the clip has not started playing within 900ms the whole thing is abandoned rather than making someone watch a black screen. A 9-second timer removes it even if something unforeseen goes wrong.

The run of it, timed from the moment the film starts playing: skip offered at 1.0s, the card at 2.45s as the bird clears frame, the card beginning a nine-tenths-of-a-second fade at 4.25s, the black holding behind it and only lifting from 4.6s, the page coming up at 5.0s once the name is nearly out, everything gone at 5.95s. The order matters more than the numbers: the name reaches zero before the page reaches any real opacity, which is what keeps her name in pink from hanging over the hero's own name. The page is held at zero opacity by `body.intro-hold` while the opening runs and fades up under `body.intro-reveal`, so it arrives as its own movement rather than turning out to have been sitting there behind a veil. Both classes are removed on every path out, including the failure paths — a skip removes the hold while the curtain is still opaque, so the switch is never seen — and if this stylesheet never loads, no rule hides anything. The card's three parts arrive a beat apart (logo, name, line) through transition delays rather than timers, and on the way out they go a third of a second ahead of the backdrop — otherwise her name in pink is still hanging over the hero's own name as the page comes up.

`Images/logo-intro.png` is the nav mark recoloured into the phoenix's palette: luminance mapped through deep magenta, hot pink and a near-white tip, then quantised to 200 colours, which takes it from 147KB to 32KB with no visible loss. The original mark is untouched and still used everywhere else.

The chat bubble shares the 9999 layer, so `body.intro-up` hides it while the opening runs; that class is removed on every exit path.

`tests/intro_check.py` exists because two things here broke silently: the skip button lost its styling and the card lost the rules that reveal it, both times because a stylesheet edit cut between two markers and took the rules in between with it. The test asserts what is on screen rather than what the code does — the right film for the device, the name and logo and line actually visible when the card is up, the skip actually styled, and the page at full opacity after a normal run, a skip, a reduced-motion visit and a blocked video. Run it against a local server on port 5500.

**Changing the clip:** keep the background pure black and the subject off the bottom-right corner, drop any audio track, and aim for under about 3 seconds. The grade and crop that produced the current one:

```
ffmpeg -i raw.mp4 -filter_complex "[0:v]trim=start_frame=4:end_frame=72,setpts=PTS-STARTPTS,\
delogo=x=1133:y=573:w=54:h=54,\
curves=all='0/0 0.07/0.0 0.5/0.53 1/1',eq=contrast=1.12:saturation=1.16:gamma=0.97,\
scale=1178:662,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,scale=2560:1440,\
zoompan=z='1+0.12*on/68':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=24,\
fade=t=in:st=0:d=0.25[v]" -map "[v]" -an -c:v libx264 -crf 20 -preset slow out.mp4
```

`delogo` removes the generator's watermark, which measures 48x48 at (1136, 576) in the raw frame. Painting it out with a black box instead leaves a 178x144 hole that every passing ember vanishes into — obvious against a clip this full of them, and the first thing anyone notices. Measure the mark before covering it: `delogo` interpolates from the border of its box, so the box wants to be tight. The scale-then-pad before the zoom is what gives the push-in room to move without clipping the wings — the raw clip fills the frame from the moment the bird forms.

## Talk to Me (live voice assistant)

A page before **What's New** where visitors talk to a Gemini Live assistant (English, Tamil, Hindi, French, Japanese; interruptible). Files: `voice.py` (backend), `JS_Files/voice.js`, `CSS_Files/talk.css`, page `#page-talk` in `index.html`.

**Layout:** past 1250px the language chips and the mode buttons move into the left column, which hands their height — about 110px — to the phoenix, and the middle column takes the largest share of the width. Between that and the heading, the phoenix went from 360px to about 560px on a 1920 screen. Those two move in the DOM on resize rather than being duplicated, because a narrow screen has no left column to put them in.

This page carries no section heading of its own — "Talk to Gwen" and its rule are there for screen readers only, because the heading plus a section's usual padding was taking the top fifth of the window to say what the page already says. Past 1250px the room goes into type, cards and the orb, so the whole thing can be read from across a desk. The cards column fades out at the bottom rather than slicing the last card off, so a column holding more than fits reads as scrollable.

On a screen at least 950px wide and 600px tall the page splits in two — Gwen on the left, the conversation on the right — and the page itself is pinned so only the transcript scrolls. The orb takes whatever height is left, so a short laptop screen shrinks it rather than pushing the controls out of view. Narrower or shorter screens keep the normal stacked, scrolling page.

**The orb:** a flame drawn in code (`JS_Files/flame.js`) that the phoenix rises out of on the first reply, hovers in while listening, glows in while speaking, and falls to dust back into when the conversation ends (`JS_Files/phoenix.js`, clips in `Animation/phoenix/`). The clips are keyed with a small WebGL shader that turns their black background transparent, so they sit on the page in either theme, and they're only downloaded when someone opens the page.

**How it works:** the browser asks the backend for a short-lived, one-use Gemini token (`POST /voice/token`). The real API keys never reach the page. The browser then talks to Gemini directly, and when the model needs facts it calls `search_portfolio` / `get_contact_info`, served by `/voice/search` and `/voice/contact` from the same index as the text chat.

**Set in Render → Environment:**
| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY`, `GEMINI_API_KEY_2` … `_5` | up to 5 keys (or one comma-separated `GEMINI_API_KEYS`) |
| `GEMINI_LIVE_MODEL` | default `gemini-3.8-live`; change if Google renames it |
| `GEMINI_API_VERSION` | default `v1alpha` (try `v1beta` if token minting fails) |
| `GEMINI_VOICE` | default `Leda` — other prebuilt names include Aoede, Kore, Zephyr, Puck, Charon, Fenrir, Orus; check your AI Studio console for what the model supports |
| `VOICE_SESSION_SECONDS` (900) | how long one token stays usable |
| `VOICE_KEY_CONCURRENT` (2) | sessions at once per key — 5 keys = 10 concurrent visitors |

**No visitor limits:** conversations aren't capped by length or by how many a visitor may have. The only ceiling is `VOICE_KEY_CONCURRENT` per key. A session that outlives its token reconnects by itself on a fresh one, and the page calls `/voice/done` when it ends so the key frees up immediately.

**Gwen:** the assistant is named Gwen and introduces herself. She ends the conversation herself through an `end_call` tool when the visitor says goodbye in any language, backed by a short list of unmistakable farewells in `JS_Files/voice.js`.

**"Hey Gwen" (toggle under the orb):** the wake word runs entirely on the visitor's device through `JS_Files/wake.js`, using three ONNX models from [openWakeWord](https://github.com/dscripka/openWakeWord) in `Models/wake/` (Apache-2.0, see the NOTICE there). The microphone is read, turned into mel frames, embedded and scored in the browser — no audio, transcript or score leaves the machine, and nothing is sent anywhere until it fires. It is **off until switched on**, and the choice is remembered per browser. Switching it on downloads about 3.3MB of models plus the ONNX runtime from a CDN; nothing is fetched while it is off. Threshold 0.5, 3-second cooldown, and the orb can always be tapped instead.

**Two ways to hear "Hey Gwen".** The page tries `Models/wake/hey_gwen.onnx` first, then a voice taught in the browser, then the pretrained `hey_mycroft_v0.1.onnx` so the toggle still does something untaught. Nothing in the code needs editing to switch between them.

*Teach it, in twenty seconds (no training, works today).* Press **Teach it "Hey Gwen"** in the left column and say the phrase three times, then talk normally for a few seconds. Each take becomes embeddings — numbers that cannot be played back — kept in `localStorage` under `gwen-wake-voice`; afterwards what is heard is scored against them. Because it is matched against one person's voice it is tuned to whoever taught it, so it is best for demoing. Pressing the button again replaces the old takes.

The few seconds of ordinary talk are what make it usable. Any two pieces of speech point in much the same direction, so a sentence that was not the phrase still scored around 0.9 against the takes and the wake word fired on conversation in the room. The direction ordinary talk has in common is now measured during teaching and taken out of both sides before they are compared. Measured on the embedding models themselves, that moves a held-out phrase from 0.99 to 0.95 and other speech from 0.93 down to 0.31 — the gap goes from 6 points to 39. The bar is then placed inside that gap, nearer the speech end, with a floor of 0.70; a window also has to carry roughly the energy of the taught phrase, and three frames in a row have to clear the bar. If the phrase lands close to your ordinary speech the hint says so, because that is the condition in which it starts on its own.

Takes recorded before this are not re-used — there is no way to know where their bar should have been — so the button asks to be taught again.

*Train it, for everyone's voice (about an hour, once).* A trained model recognises the phrase from any speaker:

1. Open openWakeWord's automatic training notebook: <https://colab.research.google.com/drive/1q1oe2zOyZp7UsB3jJiQ1IFn8z5YfjwEb> (linked from their README). A free Colab GPU runtime is enough.
2. Set the target phrase to `hey gwen` and run it through. It synthesises the training clips itself — you don't record anything.
3. Drop the exported `hey_gwen.onnx` into `Models/wake/` and push.

That's all: the page already asks for that filename first, and the hint and status lines follow whichever is in use, so they only promise "Hey Gwen" when that is really what is being listened for.

**Tuning and testing it:** add `?wake=debug` to the page URL and the line under the orb shows the live score against the bar and which detector is running; `?wake=0.84` tries another bar without teaching it again. Say the phrase twenty times and count how many fire (misses), then leave it running through ten minutes of ordinary talk and count any that fire on their own (false triggers). A taught voice sets its own bar; a trained model uses 0.5. Raise it if it fires by itself, lower it if it misses.

**What hasn't been tested:** the flow was checked in a real browser with recorded audio — all four phases run, a v2 record with its nuisance direction is stored, and a teaching that cannot separate the phrase from the rest says so instead of firing on everything. The separation itself was measured in Python against the same ONNX models, with synthetic speech. Whether a human voice saying "Hey Gwen" clears the bar it sets for itself can only be found out with a microphone.

**Cards:** the left column shows what the answer touches on, and it fills in **as Gwen speaks** rather than once she has finished. The list lives in `JSON_Files/voice-cards.json`: `match` (a strong phrase) or `also` (a weaker one), with what the visitor asked counting double and a cap on how much a long phrase can be worth. Everything scoring within about two-thirds of the best match appears, up to four cards, so an answer that names the hackathon, the certification and her painting shows all three — while a passing word inside an answer about something else stays below the bar. Cards are added and removed as the answer grows; one already on screen is never rebuilt underneath the visitor. Add `doc` with a path to a `.pdf`, `.jpg` or `.png` and the card opens that file in a new tab — the resume and the Databricks certificate do that. Add `gallery` pointing at a JSON file and every image named in that file becomes a carousel **in the column itself**, under that card's link: CSR, Beyond Work, Education and the hackathon show their own photos that way. Only the strongest card with photos gets a carousel, and it shrinks when there is more than one card so the whole set stays in view. It turns by itself every four and a half seconds and waits while the pointer is over it, so the photos can be watched without touching anything while Gwen talks; clicking one opens it full size. A card whose gallery has no photos to find stays a plain link. Adding a photo to one of those files is enough, nothing here needs editing — the card list and the galleries are fetched with revalidation, so editing `voice-cards.json` takes effect on the next load with no version to bump.

**Where a card points:** `link` is a page slug from `PAGE_SLUGS` (`#projects`, `#experience`, `#beyond-work`…), so check it against that list when adding one — `#education` for a certificate that is actually shown on the home page was how the Databricks card ended up on the wrong page. A `match` phrase has to name the thing itself, not the platform around it: bare `databricks` pulled the certificate card into every answer about the migration, so that card matches `databricks certified` and `data engineer associate` instead.

**Interview mode:** a toggle under the orb. Gwen opens by asking what role the visitor is hiring for, then leads with the work that fits it, names the closest projects, and says plainly where Anchana has less experience.

**What visitors ask:** every voice turn is logged through the same path as the text chat, tagged `[voice <lang>]`, so it lands in `logs/chat_logs.csv` and the Google Sheet. Download it at `/admin/chat-logs?key=ADMIN_KEY`.

**Languages:** Auto by default — the assistant follows whichever language the visitor speaks and switches with them mid-conversation. The note that steers her is added to the conversation without asking for a reply (`sendClientContent` with `turnComplete: false`); sent as ordinary input it read as a second question and she answered the first one all over again. Nothing is sent at all when the visitor's first language is English, which is where she starts anyway. It doesn't rely on Gemini's own guess (which hears Hindi for Tamil): `JS_Files/voice.js` reads the visitor's own transcript, decides the language from the script (Tamil, Devanagari, Japanese) or from a word list for romanised Tamil and French, and steers the live session. Picking a chip instead pins that language with a BCP-47 code (`ta-IN`, `hi-IN`, `fr-FR`, `ja-JP`, `en-US`) and turns the following off. Either way the conversation is never restarted.

**Key rotation:** sessions are spread over the keys (max 2 at once per key). A key that errors is rested (5 min, doubling up to 6 h; auth errors 6 h) and the next key is used. If a session drops in its first seconds, the page asks for a new token and retries on another key.

**Check it:** `/voice/health` shows if voice is enabled; `/voice/status?key=ADMIN_KEY` shows key health (no key material).

**Privacy:** voice streams to Google Gemini; this site stores no audio or transcripts. Free-tier Gemini data may be used by Google, and EEA/UK/Swiss users technically require paid-tier keys, so review the Gemini API terms.

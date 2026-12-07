<p align="center">
  <img src="assets/cover.png" alt="LetsMeet: from “we should hang out” to a real plan. A Telegram group bot." width="100%" />
</p>

<h1 align="center">LetsMeet</h1>

<p align="center">
  <strong>Find a time your friends are actually free, right inside the group chat.</strong>
</p>

<p align="center">
  <a href="https://t.me/MyLetsMeetBot?startgroup=true"><img src="https://img.shields.io/badge/Add_%40MyLetsMeetBot-to_your_group-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Add @MyLetsMeetBot to your Telegram group" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Telegram-Bot-26A5E4?logo=telegram&logoColor=white" alt="Telegram bot" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Gemini-AI-8E75B2?logo=googlegemini&logoColor=white" alt="Gemini AI" />
  <img src="https://img.shields.io/badge/Node.js-22+-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
</p>

<p align="center">
  <a href="#problem-statement">Problem</a> •
  <a href="#solution">Solution</a> •
  <a href="#workflow">Workflow</a> •
  <a href="#commands">Commands</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#repo-structure">Structure</a> •
  <a href="#deployment">Deployment</a>
</p>

---

## Problem Statement

Planning a hangout usually stalls in the group chat. Someone says "we should hang out", a few people
reply, and nothing gets decided. The usual tools add work:

- a **poll** needs someone to set it up and everyone to vote,
- a **scheduling link** makes people leave the chat and sign up,
- a **shared calendar** only works if everyone keeps it up to date.

Yet most of what's needed to pick a time is already in the chat: "landing Sat 4pm", "late shifts all week".

## Solution

LetsMeet ([@MyLetsMeetBot](https://t.me/MyLetsMeetBot)) is a Telegram group bot that turns chat into a confirmed plan, with no polls, links, sign-ups or DMs.

1. **Listens, with consent.** Once an admin enables it, it picks up casual availability from the chat.
2. **Suggests three times.** It ranks the best times and posts them on one card.
3. **Everyone taps.** People tap every time that works for them.
4. **Locks the plan.** When enough people agree, it posts a calendar invite (`.ics` + Google Calendar link).
5. **Decides when nobody does.** If votes are split, it picks the most popular time or posts fresh options.

Privacy is built in: raw messages are never stored, nobody can change someone else's availability, and
the group only ever sees counts ("3 free in chat", "4/5 likely free"), never reasons.

## Workflow

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-1.png" alt="Ana adds LetsMeet to the group and it posts a consent message with an Enable button" width="250" /><br/>
      <b>1. Add the bot</b><br/>
      LetsMeet explains what it does and reads nothing until an admin taps <b>Enable</b>.
    </td>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-2.png" alt="Telegram's Admin rights screen for LetsMeet with only Pin messages turned on" width="250" /><br/>
      <b>2. Make it an admin</b><br/>
      In the group, promote LetsMeet to admin and turn on <b>only Pin messages</b>. That lets it read the chat once tagged and pin the final time.
    </td>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-3.png" alt="Ana taps Enable; the bot says it's ready and posts its quick guide, commands and how to edit a poll" width="250" /><br/>
      <b>3. Enable it</b><br/>
      An admin taps <b>Enable</b>. LetsMeet says it's ready and posts a quick guide, its commands and how to edit a poll.
    </td>
  </tr>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-4.png" alt="Ana tags the bot, it starts listening, and friends say when they're free" width="250" /><br/>
      <b>4. Tag it to listen</b><br/>
      Tag <code>@MyLetsMeetBot</code>. It starts listening while friends chat about when they're free.
    </td>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-5.png" alt="Ana types @MyLetsMeetBot plan and the bot posts a vote card with the times people mentioned" width="250" /><br/>
      <b>5. Tag it to plan</b><br/>
      Say <code>@MyLetsMeetBot plan</code>. It stops listening and posts the times people mentioned.
    </td>
    <td align="center" valign="top" width="33%">
      <img src="assets/workflow-6.png" alt="Votes come in, the organizer confirms, and the locked time is pinned with a calendar invite" width="250" /><br/>
      <b>6. Vote, lock and pin</b><br/>
      Everyone taps. When enough agree, the organizer confirms, and the time is pinned with a calendar invite.
    </td>
  </tr>
  <tr>
    <td align="center" valign="top" colspan="3">
      <img src="assets/workflow-7.png" alt="Someone tags the bot by mistake and Ana types /cancel, so it stops listening and forgets what it heard" width="250" /><br/>
      <b>7. Cancel anytime</b><br/>
      <code>/cancel</code> stops it listening and forgets everything it heard.
    </td>
  </tr>
</table>

## Commands

| Command | What it does |
| --- | --- |
| `/listen` | Start listening for meeting times (until `/plan`) |
| `/plan` | Find a time from what you said |
| `/cancel` | Stop listening and forget what I heard, or cancel the current plan |
| `/help` | LetsMeet quick guide |

Tagging `@MyLetsMeetBot` works like `/listen`, and `@MyLetsMeetBot plan` works like `/plan`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Language | TypeScript, Node.js 22+ |
| AI | Gemini (`@google/genai`), validated with Zod |
| Chat platform | Telegram via grammY |
| Storage | SQLite + Drizzle ORM |
| Dates & calendars | luxon, `ics` |
| Demo UI | React 19 + Vite |
| Testing | Vitest |

## Repo Structure

```
LetsMeet/
├── src/
│   ├── core/          engine: buffer, extraction, slot ranking, voting, rendering
│   │   └── engine/    flows: consent, planning, lock, after-lock
│   ├── llm/           AI clients: Gemini, offline fallback
│   ├── platform/      telegram/ (the bot), web/ (demo server), memory/ (tests)
│   ├── db/            database schema and client
│   ├── store/         data access
│   ├── sim/           chat simulator
│   └── eval/          extraction accuracy evaluation
├── demo/web/          Demo Studio UI (React + Vite)
├── test/              Vitest test suites
├── fixtures/          sample chats and golden test set
├── drizzle/           database migrations
├── scripts/           privacy check, test runner
└── assets/            bot profile picture
```

## Deployment

LetsMeet is one Node.js process with a SQLite file. Any always-on server with a persistent disk works
(a small VPS, or Fly.io / Railway with a volume).

**Free 24/7 hosting:** see [deploy/google-cloud.md](deploy/google-cloud.md) to run it on Google Cloud's
free `e2-micro` VM. One script ([deploy/gcp-setup.sh](deploy/gcp-setup.sh)) does the setup and updates.

**1. Create the bot.** In [@BotFather](https://t.me/BotFather), send `/newbot` and copy the token. Then
send `/setprivacy` → your bot → **Disable**, so it can read group messages (or make the bot a group admin instead).

**2. Install and configure.**

```bash
git clone <your-repo-url> letsmeet && cd letsmeet
npm ci
cp .env.example .env
```

Set these in `.env`:

| Variable | What it is |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token from BotFather (required) |
| `GEMINI_API_KEY` | Key from [Google AI Studio](https://aistudio.google.com/apikey) |
| `DATABASE_PATH` | SQLite file on the persistent disk, default `./data/slotbot.db` |
| `DEFAULT_TZ` | Group timezone, e.g. `Asia/Kuala_Lumpur` |

**3. Run it.**

```bash
npm start
```

To keep it running after a reboot or crash, use a systemd service:

```ini
# /etc/systemd/system/letsmeet.service
[Service]
WorkingDirectory=/opt/letsmeet
EnvironmentFile=/opt/letsmeet/.env
ExecStart=/usr/bin/npm start
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now letsmeet
```

**Notes**

- Run **only one instance**. Telegram long polling allows a single connection per bot.
- A restart keeps all plans, votes and reminders. Only recent unprocessed chat is lost.
- No Telegram account or API key? Try `npm run demo` to open the Demo Studio in your browser.

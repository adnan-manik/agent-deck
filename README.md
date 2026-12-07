# Agent Deck

Run the coding agents on your laptops from your phone.

Agent Deck puts a small service on each laptop and an app on your phone. From the phone you can see every Claude Code and Codex chat on every laptop, carry on any of them, start new ones, answer the agents' questions, approve their steps, open files and use a terminal. It runs on your own free Cloudflare account, and what you and your agents write is encrypted between phone and laptop, so the relay in the middle can't read it.

## What it does

- **Every chat, live.** The Chats tab lists the Claude Code and Codex chats on each laptop, including the ones from the Claude and Codex desktop apps. They are grouped by laptop, then app, then project, and worktrees are kept with their project. A message you send carries on the same chat on the laptop instead of making a copy. While a chat is open on the phone, what happens on the laptop shows up by itself.
- **Model, effort and permissions** per chat, with the lists coming from Claude Code and Codex. New chats start in **Auto**, which gets on with safe steps and only asks about risky ones. "Always allow in this project" is saved, so the agent stops asking the same thing.
- **Requests in one place.** When an agent needs an answer or an approval, it shows on the home screen and as a notification.
- **Tidy transcripts.** A run of tool steps folds into one line, such as "Edited app.js, ran 3 commands". Tap it to see each step and its output.
- **Files.** Images, text and Markdown open on the phone, and PDFs and documents open in another app. You can browse a project's files and attach photos or files to a message.
- **Laptops.** Each laptop shows its CPU, memory and battery, and has a terminal. You can open Claude, Codex, Antigravity, VS Code or a terminal on it, and get told when it turns on.
- **Tasks.** A simple task board whose tasks you can hand to an agent.
- **Fingerprint unlock** on Android, so you don't have to type the PIN every time.
- **WhatsApp (optional).** Get an agent's questions on WhatsApp and reply there.
- **Gemini CLI** chats can also be started from the phone.

## How it works

```
 phone app  ⇄  relay (your Cloudflare account)  ⇄  agent-deck service on each laptop  ⇄  Claude Code / Codex / Gemini CLI
```

- **`src/`** is the laptop service (Node.js). It listens on `127.0.0.1` only and connects out to the relay, so nothing on the laptop is opened to the internet. It runs the agents through the Claude Agent SDK, the Codex app-server and the Gemini CLI's ACP mode, and reads their chat files to list the desktop apps' chats.
- **`relay/`** is a Cloudflare Worker with one Durable Object room per laptop. It serves the phone app and passes sealed messages between phones and laptops. Laptops prove who they are with a key whose hash is stored in the Worker.
- **`app/`** is the phone app: Preact and htm, with no build step. It works as an installable web app on iPhone and inside the Android app.
- **`android/`** is a small Android wrapper (plain Java, no Gradle) that adds notifications, fingerprint unlock and opening files in other apps. `app/agent-deck.apk` is a prebuilt copy.
- **Encryption** (`app/secure.js`, used by both sides): every connection makes new ECDH keys, mixed with a secret both sides already share (the pairing code the first time, the phone's own key after that). Messages are sealed with AES-GCM and numbered, so a relay can't read, change, replay or reorder them.

## Install

You need Windows, [Node.js](https://nodejs.org) 22.12 or newer, and a free Cloudflare account.

```powershell
git clone https://github.com/adnan-manik/agent-deck.git
cd agent-deck
npm install
npm install -g .
agent-deck setup
```

`setup` asks for a PIN, deploys the relay to your Cloudflare account (a browser window opens to sign in), and shows a QR code. Scan it with your phone:

- **Android:** download and install the app, then go back to the page and tap "Open the app and pair".
- **iPhone:** in Safari, tap Share, then "Add to Home Screen", open Agent Deck from the home screen and type the pairing code.

To add another laptop, run `agent-deck relay` on the first one. It shows an address and a join code to type in when you run `agent-deck setup` on the new laptop.

Sign in to the agents on each laptop: `claude auth login` for Claude Code (the Claude desktop app signs in separately), the Codex app for Codex, and `gemini` for Gemini CLI.

`setup/` has an `Install.cmd` that does all of this from a packed copy (`npm pack`), for laptops without git.

### Commands

| Command | What it does |
| --- | --- |
| `agent-deck setup` | Set up, or start again after `stop` |
| `agent-deck setup tailscale` | Connect through Tailscale instead of the relay |
| `agent-deck pair` | A new pairing code (works once, for 10 minutes) |
| `agent-deck relay` | Address and join code for your other laptops |
| `agent-deck phones` | List paired phones |
| `agent-deck remove <id>` | Remove a phone, for example a lost one |
| `agent-deck pin` | Change the PIN |
| `agent-deck stop` | Stop it, so no phone can connect |
| `agent-deck autostart off` | Don't start when you sign in to Windows |

## Security

- A paired phone with the PIN can do anything you can do on the laptop. If you lose the phone, run `agent-deck remove` on each laptop.
- The relay can't read your messages, but it does serve the app itself, so protect your Cloudflare account with two-step login.
- Everything the service keeps (PIN hash, phone keys, push keys, chats it started) lives in `~/.agent-deck` on the laptop and never goes into this repository.
- WhatsApp is different: Meta can read those messages, and a reply there can approve an agent's step without the PIN.

## Development

```powershell
npm test             # the laptop service, with fake agents
npm run test:relay   # the relay, in a local Worker (needs wrangler)
```

To try the service without touching your real setup, point it at another folder and port: `AGENT_DECK_HOME` and `AGENT_DECK_PORT`. The tests also use `CLAUDE_CONFIG_DIR` and `AGENT_DECK_CODEX` to stand in for Claude Code and Codex.

To rebuild the Android app, run `node android/build.mjs` with `ANDROID_TOOLS` set to a folder that has the Android SDK (build-tools 36, platform 34) and OpenJDK in it. The signing key is made on first build in `~/.agent-deck/android-key.p12`. Keep it, because Android only installs an update over an app signed with the same key.

## Limits

- Windows laptops only, for now.
- claude.ai web chats aren't stored on the laptop, so they can't be shown.
- The Claude desktop app shows messages sent from the phone after you reopen that chat there.
- The laptop must be on. Agent Deck keeps it awake while an agent works, but closing the lid can still put it to sleep.

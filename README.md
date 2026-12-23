# Agent Deck

Run the coding agents on your laptops from your phone.

Agent Deck puts a small service on each laptop and an app on your phone. From the phone you can see every Claude Code and Codex chat on every laptop, carry on any of them, start new ones, answer the agents' questions, approve their steps, open files and use a terminal. It runs on your own free Cloudflare account, and what you and your agents write is encrypted between phone and laptop, so the relay in the middle can't read it.

## What it does

- **Every chat, live.** The Chats tab lists the Claude Code and Codex chats on each laptop, including the ones from the Claude and Codex desktop apps. They are grouped by laptop, then app, then project, and worktrees are kept with their project. A message you send carries on the same chat on the laptop instead of making a copy. While a chat is open on the phone, what happens on the laptop shows up by itself.
- **Model, effort and permissions** per chat, with the lists coming from Claude Code and Codex. New chats start in **Auto**, which gets on with safe steps and only asks about risky ones. "Always allow in this project" is saved, so the agent stops asking the same thing.
- **Requests in one place.** When an agent needs an answer or an approval, it shows on the home screen and as a notification.
- **Tidy transcripts.** A run of tool steps folds into one line, such as "Edited app.js, ran 3 commands". Tap it to see each step and its output.
- **Files.** When an agent names a file in a reply, tap it to download it to the phone or copy its path. Pictures and videos it shares, and pictures it looks at, show right in the chat; other files show as a card. Text and Markdown open on the phone, and PDFs and documents open in another app. You can browse a project's files and attach photos or files to a message.
- **Open apps.** A laptop's page lists the apps open on it, like Task Manager, with their memory and CPU use, and can close or end one (Windows).
- **Laptops.** Each laptop shows its CPU, memory and battery, and has a terminal. You can open Claude, Codex, Antigravity, VS Code or a terminal on it, and get told when it turns on.
- **Tasks.** A simple task board whose tasks you can hand to an agent.
- **Fingerprint unlock** on Android, so you don't have to type the PIN every time.
- **WhatsApp (optional).** Get an agent's questions on WhatsApp and reply there.
- **Gemini CLI** chats can also be started from the phone.
- **Any Claude session can text you.** Sessions in the terminal or the desktop app, not just the ones you start from the phone, can message you, ask you something and hear your answer.
- **Claude can call you.** When it really needs you, Claude rings your phone like a phone call: Answer opens the chat, and Claude hears whether you answered. Tell it "call me when it's done".
- **Talk with Claude.** In the Android app, talk instead of typing: the reply is read aloud, and the phone listens for yours. Answering a call starts the same conversation.
- **Updates in one tap.** Laptops check this repository's releases every few hours. The phone shows what's new, and **Update** installs it on every laptop, then the relay and the app on your phone.

## How it works

```
 phone app  ⇄  relay (your Cloudflare account)  ⇄  agent-deck service on each laptop  ⇄  Claude Code / Codex / Gemini CLI
```

- **`src/`** is the laptop service (Node.js). It listens on `127.0.0.1` only and connects out to the relay, so nothing on the laptop is opened to the internet. It runs the agents through the Claude Agent SDK, the Codex app-server and the Gemini CLI's ACP mode, and reads their chat files to list the desktop apps' chats.
- **`relay/`** is a Cloudflare Worker with one Durable Object room per laptop. It serves the phone app and passes sealed messages between phones and laptops. Each laptop has its own key, and the relay keeps the list of keys and the room each one opens in its own storage, so sending the relay again never changes who can connect. A laptop with a key the relay doesn't know is asked to wait, and shows on the phone, which approves it through a laptop already on the list. The key of the laptop that sent the relay may take a room nobody has yet: that's how the first laptop, and laptops set up before 0.3.7, get on.
- **`app/`** is the phone app: Preact and htm, with no build step. It works as an installable web app on iPhone and inside the Android app.
- **`android/`** is a small Android wrapper (plain Java, no Gradle) that adds notifications, fingerprint unlock, saving files to Downloads and opening them in other apps. `app/agent-deck.apk` is a prebuilt copy.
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

To add another laptop, run Install.cmd (or `agent-deck setup`) on it, answer **y**, and give it your relay's address, the one the app opens on your phone. The new laptop asks to join, and you approve it on Home on your phone. Check that the code the phone shows matches the one the laptop shows. Relays from before 0.3.7 still need the join code from `agent-deck relay code`.

Sign in to the agents on each laptop: `claude auth login` for Claude Code (the Claude desktop app signs in separately), the Codex app for Codex, and `gemini` for Gemini CLI.

`setup/` has an `Install.cmd` that does all of this from a packed copy (`npm pack`), for laptops without git.

### Commands

| Command | What it does |
| --- | --- |
| `agent-deck setup` | Set up, or start again after `stop` |
| `agent-deck pair` | A new pairing code (works once, for 10 minutes) |
| `agent-deck relay` | The relay's address, this laptop's check code and its connection |
| `agent-deck relay forget` | Leave the relay, to join it again or set up another |
| `agent-deck phones` | List paired phones |
| `agent-deck remove <id>` | Remove a phone, for example a lost one |
| `agent-deck pin` | Change the PIN |
| `agent-deck stop` | Stop it, so no phone can connect |
| `agent-deck autostart off` | Don't start when you sign in to Windows |
| `agent-deck claude on|off` | Let every Claude session here text you, or stop it |

## Texts from any Claude session

The service adds a small MCP server, `src/mcp.js`, to Claude Code for every project (`claude mcp add --scope user agent-deck`), once. Every Claude session on the laptop then has five tools:

| Tool | What it does |
| --- | --- |
| `notify` | Sends you a message. You can reply to it. |
| `ask` | Asks a question, with choices if it has them, and waits for your answer (2 minutes unless it says otherwise). |
| `wait_for_answer` | Keeps waiting for an answer. |
| `inbox` | Reads what you wrote to it from the phone. Every other tool says when there's something new. |
| `call` | Rings your phone, like the call below. |

Messages and questions show on Home in the app, and on WhatsApp if it's connected. The tools reach the service on `127.0.0.1` with a key from `~/.agent-deck/local.key`, so web pages can't use them. Chats started from Agent Deck don't get these tools, because they already reach your phone. Turn it off under **Texts from Claude** on the laptop's page, or with `agent-deck claude off`.

## Calls

Chats that run through Agent Deck give Claude one extra tool, `call_user` (`src/agents/claude.js`). Its description tells Claude to use it only when it needs you right now: you asked it to call, it's blocked on a decision that can't wait, or something is going wrong. When Claude calls:

- The Android app rings like an incoming call, with your ringtone, until you answer, decline or a minute passes. Answer starts talking with Claude (see [Talking](#talking)); where the phone can't talk, it opens the chat that called.
- A browser or iPhone gets an urgent notification that stays on screen, and the page rings while it's open.
- WhatsApp, if connected, gets a message. WhatsApp's agent service only sends messages, so it can't ring.
- Claude is told whether you answered, declined or missed it, and is asked not to call again for the same thing.

The Android app plays your ringtone and vibrates itself (`android/java/app/agentdeck/Ring.java`), like a phone app, so a muted notification channel can't silence a call. It follows the phone's ring mode.

It rings with the app closed too. Some phones (Xiaomi above all) freeze the app's page in the background, so the app has a small connection of its own, the bell (`Bell.java`), in the relay room's waiting channel. When a call starts, the laptop tells the relay only the call's random id, the relay passes "ring <id>" to the phones waiting there, and the bell rings. "ring-end <id>" stops it. The waiting channel never carries who is calling or why; the call screen shows that once the app opens and reconnects. If a phone still doesn't ring, the **Calls** section on the laptop's page lists the phone settings that are missing, and `~/.agent-deck/connections.log` shows when the phone was connected.

A call is a conversation. Claude sessions outside Agent Deck call with `call` and its first words, `say`. When you answer in the Android app, the phone says them, listens, and your spoken answer is what `call` returns. Claude carries on with `ask`, each one read aloud and answered by voice, and ends with `hang_up`, which says goodbye and closes the call on the phone. If you hang up first, the question it's waiting on ends with "they hung up". A chat started from Agent Deck talks the same way through the chat itself.

A chat can call at most once every 3 minutes, and no more than 6 calls ring in an hour (`src/calls.js`). Each laptop's page in the app has a switch to turn calls off, and a button to ring your phone as a test. Codex and Gemini can't call yet.

## Talking

The Android app can talk with an agent, like a phone call (`app/talk.js`, `app/call.js`). It uses the phone's own speech: text-to-speech reads the agent's words, and Android's speech recognition writes down yours (`android/java/app/agentdeck/Voice.java`). Nothing is recorded or sent anywhere else.

- The sound comes from the earpiece, like a call, and the screen goes off at your ear. **Speaker** switches to the loudspeaker; a headset is used when one is connected.
- It listens the whole time, even while it speaks. Talk over it and it stops to hear you. Say something while the agent works and it gets it at once (Claude and Codex take it mid-task; Gemini hears it when it's done).
- It never takes its own voice for yours: what it hears that matches what it just said is dropped, and an approval or a read-out choice only counts when you say it after the question, not over it.
- The agent's reply is read aloud once it's done, without code, tables or links ("There is code in the chat"). Your words are sent with a short note that only the agent sees: you're listening, so answer in a few spoken sentences (`src/voice.js`).
- **Mute** turns the microphone off; **Chat** goes back to typing.

Approvals need a clear "yes" or "no"; anything else is left on the screen. A question with choices takes the choice's number or words. Open a call from the microphone at the top of a chat, from **Talk with Claude** on a question from a Claude session, or by answering a call. The microphone in the message box only writes down what you say.

Calls on the earpiece, and listening while it speaks, need the Android app from 0.3.10 on; older apps take turns. Talking at all needs the Android app from 0.3.6 on. A browser or iPhone gets everything else, but not talking.

## Updates

Each laptop checks [the latest release](https://github.com/adnan-manik/agent-deck/releases/latest) a minute after it starts and every 6 hours after that. When a newer one is out, the phone's home screen says so, with the release notes. Tapping **Update**:

1. Each laptop downloads `agent-deck-<version>.tgz` from the release and checks it against the SHA-256 checksum GitHub shows for it.
2. A small installer (`src/installer.mjs`) runs on its own, stops the service, runs `npm install -g` on the download and starts the service again. The laptop is offline for a minute or two. `~/.agent-deck/updates/install.log` says what happened.
3. The laptop that set up the relay sends the new relay to Cloudflare, using the sign-in Wrangler saved when you set it up. The relay then serves the new app, and the phone offers to load it. It only does so while the relay takes its key, so it can never overwrite a relay that another laptop has since set up. Other laptops never send the relay, because they may be signed in to a different Cloudflare account.
4. The Android app is only reinstalled when its own part changed (`app/apk.json`). The phone then offers "Update the Android app", and Android asks you to confirm the install.

Each laptop's page in the app shows its version, with **Check for updates**. A fork gets its updates from the repository named in its `package.json`.

Laptops on 0.3.1 or older need one update by hand: run the new `Install.cmd`. After that, they update from the phone.

## Security

- A paired phone with the PIN can do anything you can do on the laptop. If you lose the phone, run `agent-deck remove` on each laptop.
- The relay can't read your messages, but it does serve the app itself, so protect your Cloudflare account with two-step login.
- Everything the service keeps (PIN hash, phone keys, push keys, chats it started) lives in `~/.agent-deck` on the laptop and never goes into this repository.
- WhatsApp is different: Meta can read those messages, and a reply there can approve an agent's step without the PIN.
- Updates install whatever is released here, so only people who can publish releases on this repository can change what runs on your laptops. Each update starts only when you tap **Update**.

## Development

```powershell
npm test             # the laptop service, with fake agents
npm run test:relay   # the relay, in a local Worker (needs wrangler)
```

To try the service without touching your real setup, point it at another folder and port: `AGENT_DECK_HOME` and `AGENT_DECK_PORT`. The tests also use `CLAUDE_CONFIG_DIR` and `AGENT_DECK_CODEX` to stand in for Claude Code and Codex.

To rebuild the Android app, run `node android/build.mjs` with `ANDROID_TOOLS` set to a folder that has the Android SDK (build-tools 36, platform 34) and OpenJDK in it. The signing key is made on first build in `~/.agent-deck/android-key.p12`. Keep it, because Android only installs an update over an app signed with the same key.

## Releasing

1. Raise `version` in `package.json`, and add a `## <version>` section to [CHANGELOG.md](CHANGELOG.md). Its text becomes the release notes the phone shows.
2. If anything in `android/` changed, run `node android/build.mjs`, so `app/apk.json` tells phones to reinstall the Android app.
3. Commit and push to `main`, then run `npm run release`. It runs the tests, packs `agent-deck-<version>.tgz` and `agent-deck-setup.zip`, and publishes them as a GitHub release with `gh`.

## License

[MIT](LICENSE)

## Limits

- Windows laptops only, for now.
- Talking takes turns, like a walkie-talkie: you can't interrupt while the agent speaks, except with **Skip**. How well it hears depends on the phone's speech recognition.
- claude.ai web chats aren't stored on the laptop, so they can't be shown.
- The Claude desktop app shows messages sent from the phone after you reopen that chat there.
- The laptop must be on. Agent Deck keeps it awake while an agent works, but closing the lid can still put it to sleep.

# Changes

## 0.3.14

- "Update the Android app" works in the Android app: it downloads the new app from the GitHub release in the phone's browser. Before, tapping it did nothing. Every release now carries the Android app.
- The Android app is unchanged (still 0.3.13).

## 0.3.13

- File paths in a reply can be tapped: download the file to the phone (to Downloads, in the Android app) or copy its path. Folders, and paths that aren't on the laptop, stay as they were written.
- A picture or video an agent shares on its own line, or in Markdown like `![](path)`, shows right in the chat; videos play when you tap them. Other files show as a card.
- A picture the agent looks at shows in the chat, under its step.
- **Open apps** on a laptop's page, like Task Manager: the apps with a window open, with their memory and CPU use. Close one (like clicking its X), or end it, after you confirm. Windows laptops; parts of Windows itself can't be ended.
- The phone can open files up to 50 MB (it was 10 MB), so phone videos fit.
- Install the Android app once more (0.3.13): it saves files to Downloads and copies paths.

## 0.3.12

- The page knows its own version even if the phone was offline as it loaded, so "The app was updated" always shows when it should.
- A power cut or crash no longer leaves Agent Deck's files full of zeros, and the command line copes with a damaged status file.
- The Android app is unchanged (still 0.3.11).

## 0.3.11

- A question the agent hadn't finished asking (because you talked over what came before it) is asked again in full before your "yes" counts.
- The end of its own sentence, heard just after it stopped, is no longer sent as if you said it.
- A call no longer touches the phone's media volume, and its sound is put back even if the page crashes. Locking the phone in a pocket during a call ends it.
- The Speaker button shows only where the app can switch it.
- Install the Android app once more (0.3.11).

## 0.3.10

- **A call with an agent is like a phone call.** The sound comes from the earpiece, and the screen goes off at your ear. Tap **Speaker** for the loudspeaker; a connected headset is used by itself.
- **It listens the whole time,** even while it speaks: no more taking turns. Talk over it and it stops to hear you. Say something while the agent works and it gets it straight away.
- It doesn't take its own voice for yours. A "yes" to an approval only counts when you say it after the question.
- **A new call screen:** who you're talking with and for how long, what each of you said as a conversation, and Mute, Speaker, Chat and Hang up. The incoming call screen matches it.
- **The "Update the Android app" card shows again.** The app's page runs for days in the background, so it never noticed a newer app. It now checks each time you open the app, and loads a newer version of itself when you do.
- Install the Android app once more ("Update the Android app" on Home).

## 0.3.9

- **Calls ring with the app closed.** Some phones, Xiaomi above all, freeze the app's page in the background, so a call only rang once you opened the app. The Android app now has a small connection of its own that only hears "a call is ringing", and rings from that: your ringtone, the call screen, Answer and Decline. It learns nothing else, not even who is calling; the details show once the app opens.
- Answer or Decline in the call notification works even before the app has reconnected.
- The laptop page's **Calls** section lists any phone setting that still stops a call from ringing or showing its screen, with a button to each: notifications, running in the background, full screen call screen, and on Xiaomi phones Autostart, Battery saver and "Other permissions".
- The Android app now stays connected while calls are on, not only when you asked it to tell you about the laptop.
- The laptop keeps a short log of when each phone connects, leaves and goes to the background (`connections.log` in `~/.agent-deck`), so a call that didn't ring can be explained.
- Install the Android app once more ("Update the Android app"). The relay is updated on its own.

## 0.3.8

- **A call from Claude is a real conversation.** When you answer in the Android app, Claude says why it called, listens to your answer, and replies out loud, turn after turn, like a phone call. Ask it something back and it answers, doing the work first if it needs to. It says goodbye and hangs up when you're done, or you hang up.
- Claude sessions in the terminal or the desktop app get this too: `call` takes its first words (`say`) and returns what you said back, `ask` carries the conversation on, and the new `hang_up` says goodbye and ends the call. If you hang up first, Claude is told the call is over.
- **Calls ring for sure.** The Android app plays your ringtone and vibrates itself, like a phone app, instead of relying on the notification sound, which a muted notification channel could silence. It follows your ring mode: silent stays silent, vibrate only vibrates.
- When it doesn't catch what you said, it asks you to say it again.
- Install the Android app once more ("Update the Android app").

## 0.3.7

- **Add laptops from your phone, without join codes.** Run Install.cmd on the new laptop, answer y, and give it your relay's address (the one the app opens). It asks to join, and you approve it on Home on your phone, after checking the code it shows.
- **The relay keeps its own list of laptops.** Each laptop's key opens only its own place on the relay. Sending the relay again, after an update or from another laptop, no longer cuts anyone off.
- **Laptops cut off by an earlier relay ask to join again** on their own. They show on Home as "wants to connect again", named after the laptop paired with your phone; approve them there. Nothing needs to be done on those laptops.
- The Laptops tab lists every laptop on your relay. **Remove** cuts one off at once and keeps it from asking again; removed by mistake, **Let it ask again** brings it back.
- Fixed: after an update, the laptop that set up the relay could send it again with its own key, even when another laptop had since set up a new relay, which cut that one's laptops off. It now sends the relay only while the relay takes its key.
- Fixed: forgetting the relay while Agent Deck runs stopped the service.

## 0.3.6

- **Talk with Claude.** In the Android app, tap the microphone at the top of a chat to talk instead of typing. Claude's reply is read aloud, then the phone listens for your answer and sends it, round and round until you hang up. Claude is told you're listening, so it answers in a few short spoken sentences and leaves code and tables in the chat.
- **Answering a call starts a conversation.** When Claude calls and you answer in the Android app, you talk with it straight away. A question from a Claude session elsewhere on the laptop can be answered the same way: tap **Talk with Claude** on it.
- Approvals by voice take a clear "yes" or "no" only, and "always allow" stays on the screen. A question with choices takes "option two" or the choice's words.
- A microphone button in the message box, and in the answer box of a question, writes down what you say, for typing by voice.
- The test call ("Ring my phone now, as a test") now reads back what you say, to check that talking works.
- Install the Android app once more ("Update the Android app"), and allow the microphone the first time you talk.

## 0.3.5

- **Any Claude session can text you, and hear your answer.** Not just chats started from Agent Deck: sessions in the terminal or the Claude desktop app too. Claude gets five tools: `notify` sends you a message, `ask` asks a question and waits for your answer, `wait_for_answer` keeps waiting, `inbox` reads what you wrote to it, and `call` rings your phone.
- Messages and questions show on Home, with your answer or reply right there. Questions with choices get a button for each. WhatsApp, if connected, gets them too: reply with a number or your own words.
- The service sets this up once, for every project, with `claude mcp add`. Turn it off on each laptop's page under **Texts from Claude**, or run `agent-deck claude off`.
- A question from a session that has ended says so, instead of waiting forever.

## 0.3.4

- **Agent Deck stands on its own.** Phones connect only through your relay. Tailscale is no longer used, and `agent-deck setup tailscale` is gone.
- Phones paired through Tailscale by an earlier version are removed, so their browser stops showing notifications under the Tailscale address. Pair them again through the relay if you still use them.
- Claude chats are told to ignore instructions to message you through other tools, since Agent Deck already reaches your phone.

## 0.3.3

- **Claude can call you.** When it really needs you (you asked it to call when it's done, it's blocked on a decision that can't wait, or something is going wrong), Claude rings your phone. The Android app rings like a phone call, with your ringtone, Answer and Decline, for up to a minute. Answer opens the chat. Claude hears whether you answered, declined or missed it.
- In a browser or on iPhone, you get an urgent notification that stays on screen, and the page rings while it's open. WhatsApp, if connected, gets a message too. (WhatsApp's agent service has no way to place a call.)
- Each laptop's page has **Calls**: turn it off, or ring your phone as a test. A chat can call at most once every 3 minutes, and no more than 6 calls ring in an hour.
- Install the Android app once more ("Update the Android app") so it can ring.
- The relay update picks the right Cloudflare account when one sign-in has several.
- Fixed the count of requests waiting for you on the Home tab, which showed as a small dot.

## 0.3.2

- **Updates from the phone.** Each laptop checks GitHub for a new release every few hours. The phone shows when one is out, with what's new, and an **Update** button installs it on every laptop. The laptop that set up the relay then updates the relay, which brings the new app to your phone. The Android app asks to be reinstalled only when its own part changed.
- Each laptop's page shows its version, with **Check for updates**.
- The download is checked against GitHub's checksum before it's installed.
- The Android app reports which build it is. Install it once more from "Update the Android app" so later updates can tell.
- MIT licence.

## 0.3.1

- A cleaner Chats tab. Each laptop has a header that stays at the top while you scroll, with Claude and Codex tabs under it. Every project is a card, and worktrees are kept with their project. Long folder names no longer push the page wider than the screen.

## 0.3.0

- Every Claude Code and Codex chat on each laptop, including the desktop apps' chats, carried on in place instead of copied.
- Model, effort and permission per chat, with Auto as the default.
- Tool steps folded into one line, files that open on the phone, attachments, apps you can open on the laptop, fingerprint unlock, and an alert when a laptop turns on.

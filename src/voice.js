// A message spoken on the phone carries a note for the agent: its reply is read aloud, so keep it short and spoken.
// The note goes only to the agent. Everywhere a message is shown again, it's taken off.
export const VOICE_NOTE = "\n\n[Said by voice on the phone. Your reply will be read aloud to them: answer in a few short spoken sentences. Don't read out code, commands or tables; leave those in the chat and say they're there.]";
const NOTE_AT_END = /\s*\[Said by voice on the phone\. Your reply will be read aloud to them:[^\]]*\]\s*$/;

export const withVoice = (text) => `${text}${VOICE_NOTE}`;
export const withoutVoice = (text) => (typeof text === 'string' ? text.replace(NOTE_AT_END, '') : text);

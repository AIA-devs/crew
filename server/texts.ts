export const TEXT = {
  refreshed: "Context refreshed from memory",
  refreshFailed: "Couldn’t refresh the agent’s context. Crew will try again.",
  refreshFailedBanner: (name: string) => `${name}: can’t refresh the context, Crew keeps trying.`,
  memoryPassFailing: (name: string) => `Crew couldn’t update ${name}’s memory. Nothing is lost, it keeps trying.`,
  notDeliveredYet: "The message hasn’t reached the agent yet. Crew will send it again.",
  notDelivered: "The message never reached the agent. Send it again.",
  t3Unreadable: "Crew can’t read T3 data, agent statuses may lag behind.",
  t3NotAccepting: "T3 isn’t accepting messages right now. Crew will retry.",
  t3NotStarting: "T3 isn’t starting new threads right now.",
  t3NotAnswering: "T3 isn’t answering Crew’s commands.",
  runFailed: "The agent’s turn failed.",
  limitPaused: (when: string, account?: string | null) => (account ? `The usage limit of ${account} is reached: paused until ${when}, then Crew continues.` : `Claude’s usage limit is reached: paused until ${when}, then Crew continues.`),
  limitLater: (when: string, account?: string | null) => `${account ? `The usage limit of ${account}` : "Claude’s usage limit"} is still reached: the agent answers after ${when}.`,
  limitResumed: "Claude’s usage limit has reset: Crew continued the paused work.",
  limitResumedOn: (account: string) => `The usage limit of ${account} has reset: Crew continued the paused work.`,
  limitBanner: (when: string, account?: string | null) => (account ? `The usage limit of ${account}: agents paused until ${when}, then they continue.` : `Claude’s usage limit: agents paused until ${when}, then they continue.`),
  limitBannerMany: (list: string) => `Usage limits: agents paused until ${list}, then they continue.`,
  loginBanner: "The Claude login is lost: agents are paused until you log in again.",
  loginBannerOn: (account: string) => `The login of ${account} is lost: its agents are paused until you log in again.`,
  loginBannerMany: (list: string) => `The logins of ${list} are lost: agents are paused until you log in again.`,
  loginLater: "The Claude login is lost: the agent answers once you have logged in again.",
  loginBack: "The Claude login works again: Crew continues the paused work.",
  loginBackOn: (account: string) => `The login of ${account} works again: Crew continues the paused work.`,
  runInterrupted: "The agent’s turn was interrupted.",
  runStopped: "The agent’s turn was stopped by hand in T3.",
  resent: (cancelled: boolean) => `The agent’s turn was ${cancelled ? "cancelled" : "interrupted"}. Crew sent the last message again.`,
  voiceNotRecognized: "Couldn’t recognize the voice message. Try again.",
  voiceSilent: "No speech in the voice message.",
  voiceKeyMissing: "Voice is unavailable: the server has no ElevenLabs key.",
  actionFailed: "Something went wrong. Try again.",
  subStarted: (title: string) => `Sub-agent “${title}” started`,
  subStarting: "Starting",
  subDone: (title: string) => `Sub-agent “${title}” finished`,
  subStopped: (title: string) => `Sub-agent “${title}” stopped`,
  subActive: (title: string) => `Sub-agent “${title}” is active again`,
  linked: (title: string) => `Following “${title}”, started outside Crew`,
  linkedDone: (title: string) => `No longer following “${title}”`,
  secretAsk: (label: string) => `Needs a secret: ${label}. Enter it on Crew’s web page, or in T3.`,
  secretClosed: (label: string, status: string) => `Secret “${label}”: ${status === "saved" ? "saved securely" : status === "declined" ? "declined" : "request ended"}.`,
  secretAlready: (status: string) => (status === "cancelled" ? "This secret request has ended." : "This secret request was already answered."),
  secretNotFound: "This secret request wasn’t found.",
  secretEmpty: "The secret is empty.",
  secretTooLong: "The secret is too long.",
  secretBusy: "An answer to this request is already on its way.",
  secretUnsupported: "Crew can’t pass secrets to this T3. Answer it in T3.",
  secretUnreachable: "Crew couldn’t reach T3. Try again, or answer it in T3.",
  secretUnconfirmed: "T3 didn’t confirm the answer. Check the card in a moment, or T3.",
  secretFailed: "T3 refused the answer. Try again, or answer it in T3.",
  blocked: (name: string, kind: string) => `${name} is waiting in T3: ${kind === "user_input" ? "a question" : kind === "command" ? "a command to approve" : "an action"}`,
  startOver: (name: string, tokens: number, budget: number) => `${name} started a new context at ${Math.round(tokens / 1000)}k tokens, above the ${Math.round(budget / 1000)}k budget.`,
  missedCall: (reason: string) => (reason ? `Missed call. Reason: ${reason}` : "Missed call."),
  closedByAgent: "Closed by the agent: answered in the chat.",
  speechNotRecognized: "Speech isn’t being recognized in this call.",
  agentVoiceDown: "The agent’s voice is unavailable right now.",
  callCut: " … (interrupted)",
  profileTooLong: "Name up to 32 characters, character up to 1500.",
  memoryForget: (name: string, line: string) => `Asked ${name} to forget: «${line}»`,
  memoryCorrect: (name: string, change: string) => `Asked ${name} to correct: ${change}`,
} as const;

export const INTAKE_ERRORS = {
  unknownAgent: "No such agent.",
  emptyMessage: "The message is empty.",
  noQuestion: "This question wasn’t found.",
  emptyAnswer: "The answer is empty.",
  noAudio: "The recording is empty.",
  noCalls: "Calls aren’t available right now.",
  noActiveCall: "The call has ended.",
  unknownVoice: "No such voice.",
  noAttachment: "An attachment wasn’t found. Attach it again.",
  tooManyAttachments: "At most 10 attachments per message.",
  fileTooLarge: "The file is larger than 500 MB.",
  audioTooLarge: "The recording is larger than 500 MB.",
  videoTooLarge: "The video is larger than 2 GB.",
  fileEmpty: "The file is empty.",
  noSpace: "The server’s disk has no room for this file.",
  shareUnreadable: "Crew could not read what was shared.",
  todoTitle: "The task is empty or longer than 200 characters.",
  memoryLineChanged: "This line has changed. Look again.",
  memoryCorrection: "Write the corrected line, up to 1000 characters.",
} as const;

export const AGENT_ERRORS = {
  unreadable: "Crew could not read this request.",
  name: "Name: 1 to 32 characters.",
  nameNoLetter: "The name needs a letter or a digit.",
  look: "Pick a look.",
  area: "Say what it does: up to 4000 characters.",
  persona: "Character: up to 1500 characters.",
  idTaken: (id: string) => `There is already an agent called ${id}: pick another name.`,
  folderTaken: (path: string) => `The folder ${path} already exists: pick another name.`,
  projectTaken: (path: string) => `T3 already has a project on the folder ${path}: pick another name.`,
  folderFailed: (path: string, reason: string) => `Could not create the folder ${path}: ${reason}.`,
  t3Refused: (reason: string) => `T3 did not add the project: ${reason}.`,
  setupFailed: (reason: string) => `Could not set up the agent: ${reason}.`,
  noAgent: (id: string) => `There is no agent ${id}.`,
  inCall: (name: string) => `End the call with ${name} first.`,
  notArchived: (id: string) => `${id} is not archived.`,
  noDefinition: (id: string) => `${id} has no definition any more: it was removed from the agents file.`,
} as const;

export const SERVER_FILE_ERRORS = {
  invalid: "Crew opens files by their full path, starting with / or ~/.",
  off: "Opening server files is turned off on this server.",
  outside: (roots: string) => `Crew opens files only inside ${roots}.`,
  denied: "Crew doesn’t open this file: it may hold a key, a token or a password.",
  missing: "There is no such file on the server.",
  folder: "This is a folder, not a file.",
  unreadable: "Crew can’t read this file.",
  readonly: "Crew edits only Markdown files of at most 1 MB.",
  changed: "The file changed on the server after you opened it.",
  tooLarge: "Crew saves Markdown files of at most 1 MB.",
  unwritable: "Crew can’t write this file.",
} as const;

export const SERVER_FOLDER_ERRORS = {
  off: "Crew shows no folders on this server.",
  outside: (places: string) => `Crew shows folders only inside ${places}.`,
  unreadable: "Crew can’t read this folder.",
} as const;

export const WORKSPACE_NAMES = {
  workspace: "Workspace",
  projects: "Projects",
  worktrees: "Worktrees",
  memory: "Agent memory",
  temp: "Temp",
} as const;

export const TRANSCRIPT_ERRORS = {
  failed: "Transcription failed.",
  refused: "ElevenLabs refused the key, or its credits ran out.",
  unreadable: "ElevenLabs couldn’t read this recording.",
  timeout: "The transcriber didn’t answer in time.",
  silent: "No speech in the recording.",
  tooLong: "Longer than 4 hours: not transcribed.",
  noVoice: "Speech-to-text isn’t set up on the server.",
  noSound: "Crew couldn’t take the sound out of this video.",
} as const;

const KNOWN: [RegExp, string][] = [
  [/^unknown agent/, INTAKE_ERRORS.unknownAgent],
  [/^empty message/, INTAKE_ERRORS.emptyMessage],
  [/^no question/, INTAKE_ERRORS.noQuestion],
  [/^unknown voice/, INTAKE_ERRORS.unknownVoice],
  [/^empty answer/, INTAKE_ERRORS.emptyAnswer],
];

const HUMAN = new Set<string>([...Object.values(INTAKE_ERRORS), ...(Object.values(TEXT) as unknown[]).filter((value): value is string => typeof value === "string")]);

export function humanError(message: string): string {
  if (HUMAN.has(message)) return message;
  for (const [pattern, text] of KNOWN) if (pattern.test(message)) return text;
  return TEXT.actionFailed;
}

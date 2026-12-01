export const TEXT = {
  refreshed: "Контекст обновлён из памяти",
  refreshFailed: "Не получилось обновить контекст агента. Crew попробует ещё раз.",
  refreshFailedBanner: (name: string) => `${name}: не получается обновить контекст, Crew пробует снова.`,
  notDeliveredYet: "Сообщение пока не дошло до агента. Crew отправит его ещё раз.",
  notDelivered: "Сообщение так и не дошло до агента. Отправь его ещё раз.",
  t3Unreadable: "Crew не может прочитать данные T3, статусы агентов могут отставать.",
  t3NotAccepting: "T3 сейчас не принимает сообщения. Crew повторит отправку.",
  t3NotStarting: "T3 сейчас не запускает новые треды.",
  t3NotAnswering: "T3 не отвечает на команды Crew.",
  runFailed: "Ход агента оборвался с ошибкой.",
  runInterrupted: "Ход агента прерван.",
  runStopped: "Ход агента остановлен вручную в T3.",
  resent: (cancelled: boolean) => `Ход агента ${cancelled ? "отменён" : "прерван"}. Crew отправил последнее сообщение ещё раз.`,
  voiceNotRecognized: "Не получилось распознать голосовое сообщение. Попробуй ещё раз.",
  voiceSilent: "В голосовом сообщении не слышно речи.",
  voiceKeyMissing: "Голос недоступен: на сервере нет ключа ElevenLabs.",
  actionFailed: "Не получилось выполнить действие. Попробуй ещё раз.",
  subStarted: (title: string) => `Запущен саб-агент «${title}»`,
  subQueued: (title: string) => `Саб-агент «${title}» ждёт очереди: уже работают три.`,
  subDone: (title: string) => `Саб-агент «${title}» завершён`,
  subStopped: (title: string) => `Саб-агент «${title}» остановлен`,
  subActive: (title: string) => `Саб-агент «${title}» снова активен`,
  blocked: (name: string, kind: string) => `${name} ждёт ответа в T3: ${kind === "user_input" ? "вопрос" : kind === "command" ? "подтверждение команды" : "действие"}`,
  missedCall: (reason: string) => (reason ? `Пропущенный звонок. Причина: ${reason}` : "Пропущенный звонок."),
  closedByAgent: "Закрыто агентом: ответ получен в чате.",
} as const;

export const INTAKE_ERRORS = {
  unknownAgent: "Нет такого агента.",
  emptyMessage: "Пустое сообщение.",
  noQuestion: "Этот вопрос не найден.",
  emptyAnswer: "Пустой ответ.",
  noAudio: "Запись пустая.",
  noCalls: "Звонки сейчас недоступны.",
  unknownVoice: "Нет такого голоса.",
} as const;

const KNOWN: [RegExp, string][] = [
  [/^unknown agent/, INTAKE_ERRORS.unknownAgent],
  [/^empty message/, INTAKE_ERRORS.emptyMessage],
  [/^no question/, INTAKE_ERRORS.noQuestion],
  [/^unknown voice/, INTAKE_ERRORS.unknownVoice],
  [/^empty answer/, INTAKE_ERRORS.emptyAnswer],
];

export function humanError(message: string): string {
  if (/[а-яё]/i.test(message) && !/[a-z]{4,}/.test(message.replace(/Crew|T3/g, ""))) return message;
  for (const [pattern, text] of KNOWN) if (pattern.test(message)) return text;
  return TEXT.actionFailed;
}

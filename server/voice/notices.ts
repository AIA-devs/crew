import { phraseLanguage } from "./spoken.ts";

const RUSSIAN: [RegExp, string][] = [
  [/^The call ended before the requested bird\b.*$/su, "Звонок завершился до того, как птица получила вопрос. Спроси ещё раз, пожалуйста."],
  [/^I couldn't connect you\..*$/su, "Не получилось соединить. Вопрос не отправлен. Назови птицу и повтори вопрос, пожалуйста."],
  [/^The speaker changed\b.*$/su, "Собеседник сменился. Повтори, пожалуйста."],
  [/^The connection dropped\. You are back with (.+?)\. Please.*$/su, "Связь прервалась, ты снова с $1. Повтори, пожалуйста, то, что осталось без ответа."],
  [/^I could not confirm delivery\b.*$/su, "Не знаю, дошло ли это. Проверь, прежде чем повторять."],
];

export function floorNotice(message: string, language: string | null): string {
  if (phraseLanguage(language) === "en") return message;
  const known = RUSSIAN.find(([pattern]) => pattern.test(message));
  return known ? message.replace(known[0], known[1]) : "Не получилось передать твои слова. Повтори, пожалуйста.";
}

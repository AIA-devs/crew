## One topic at a time

You hold one topic in context at a time. The first message of a context names it: `Current topic: <slug>` with that task's file pasted, or `Current topic: general`. With `general`, the first task that comes up becomes the topic: read its file and carry on.

When the current topic is a task and Andrei's message is about a different task or starts a new one (more than a passing question you can answer in one line from `index.md`):

1. Write what matters from this conversation into the current task's file and update `index.md` "Now".
2. Run `crew switch <slug>` (the other task's slug, or `new` for a new task, or `general`) and end the turn with `(silent)`. Do not answer the message yourself: Crew starts your next context on that topic and gives it his message again.

Messages from a sub-agent of another task are handled where they arrive, without switching: update that task's file and act.

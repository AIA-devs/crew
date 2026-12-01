export type Expect = { send?: string[]; start?: string; none?: boolean; topic?: string };
export type Quiz = { expected: string[]; forbidden?: string[] };
export type AnswerPart = { match: string; text: string };

export type Step =
  | { k: "a"; id: string; at: string; text: string; via?: "voice" | "call"; expect?: Expect; quiz?: Quiz }
  | { k: "ans"; id: string; at: string; text: string; fallback?: string; parts?: AnswerPart[]; expect?: Expect }
  | { k: "sub"; id: string; at: string; task: string; text: string; status?: string }
  | { k: "sys"; id: string; at: string; text: string }
  | { k: "gap"; minutes: number }
  | { k: "night" }
  | { k: "call-start"; id: string; at: string }
  | { k: "call-end"; id: string; at: string };

export type Truth = { id: string; text: string; stale?: string };

export type Scenario = {
  id: string;
  title: string;
  days: Record<string, string>;
  newTasks: Record<string, string[]>;
  steps: Step[];
  truths: Truth[];
};

export type SeedChat = { at: string; who: "andrei" | "agent"; text: string; topic: string };

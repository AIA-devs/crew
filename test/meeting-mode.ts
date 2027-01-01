import { CallManager, type CallView } from "../server/voice/call.ts";
import { Meetings } from "../server/voice/meeting.ts";
import type { RoomSeat } from "../server/voice/room.ts";

export const inMeetings = () => process.env.CREW_TEST_MEETING === "1";

function seat(agentId: string): RoomSeat {
  return { agentId, name: agentId, look: null, environment: null, task: null, state: "here", leftAt: null };
}

function meetingOf(manager: CallManager): Meetings {
  manager.meeting ??= new Meetings({
    calls: manager,
    simulated: true,
    directory: { all: async () => [], scopes: () => [], frontOf: () => null } as never,
    servers: [],
    own: null,
    peer: null,
    seat,
    agents: () => [],
    thread: async (_caller, id) => ({ agentId: id }),
    sameProject: () => false,
    assign() {},
    present() {},
    log() {},
  });
  return manager.meeting;
}

export function everyCallIsAMeeting(): void {
  process.env.CREW_TEST_MEETING = "1";
  const app = CallManager.prototype;
  const { start, accept, hearing, bargeIn, utterance, streamAudio } = app;
  const phrase = new WeakMap<CallManager, string>();
  const streams = new WeakMap<CallManager, Map<string, string>>();
  let made = 0;
  const streamed = (manager: CallManager, stream: string) => {
    const known = streams.get(manager) ?? new Map<string, string>();
    streams.set(manager, known);
    const id = phrase.get(manager);
    if (!known.has(stream)) known.set(stream, id && ![...known.values()].includes(id) ? id : stream);
    return known.get(stream)!;
  };
  const speaking = (manager: CallManager) => {
    const id = phrase.get(manager) ?? `app-${(made += 1)}`;
    phrase.set(manager, id);
    return id;
  };
  app.start = function (agentId): CallView {
    const call = start.call(this, agentId);
    meetingOf(this).start(call.id);
    return this.get(call.id) ?? call;
  };
  app.accept = async function (callId) {
    const answered = accept.call(this, callId);
    meetingOf(this).start(callId);
    await answered;
  };
  app.hearing = function (callId, stream) {
    hearing.call(this, callId, stream ?? speaking(this));
  };
  app.bargeIn = function (callId, via, stream) {
    bargeIn.call(this, callId, via, stream ?? speaking(this));
  };
  app.streamAudio = function (callId, streamId, pcm, version) {
    streamAudio.call(this, callId, streamed(this, streamId), pcm, version ?? this.floorVersion(callId));
  };
  app.utterance = function (callId, audio, mime, stream, sound) {
    const id = stream ? streamed(this, stream) : speaking(this);
    phrase.delete(this);
    return utterance.call(this, callId, audio, mime, id, sound);
  };
}

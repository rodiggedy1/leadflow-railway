/**
 * Home's morning update (owner-approved 2026-12-19, server/maya/morning.ts): today's updates from the AI teammates with
 * duties, and Refresh (runs everyone's check now, the same work as the 7:00 AM job; one run at a time).
 */
import { z } from "zod";
import { getDb } from "./db";
import { ENV } from "./_core/env";
import { opsChatProcedure, router } from "./_core/trpc";
import { elevenLabsSpeech, morningToday, voiceFor } from "./maya/morning";
import { addressedMember, buildMeetingSquad, createMeetingPass, endMeetingPass, liveFloorDeps, liveMoveDecider, liveRelayDeps, meetingFeed, meetingMembers, meetingOrigin, relayToAgent, typedMove, typedTurn, usePass } from "./maya/meeting";
import { giveFloor } from "./maya/meetingFloor";

export const morningUpdateRouter = router({
  today: opsChatProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    return await morningToday(db, Date.now());
  }),
  refresh: opsChatProcedure.mutation(async () => {
    const { startMorningUpdatesLive } = await import("./maya/live");
    const started = await startMorningUpdatesLive("refresh");
    // The check takes a minute or two; Home shows "Checking…" and picks up each update as it is posted.
    if (started.started) void started.done.then((summary) => console.info(`[Morning] Refresh finished: ${summary.checked} checked, ${summary.failed} failed`));
    return started.started ? { started: true as const } : { started: false as const, reason: started.reason };
  }),
  // The morning meeting, talking back (owner-approved 2026-12-20, ./maya/meeting): a meeting pass for the teammates in
  // it, and the live call's voices when Vapi is set up (no Vapi key, as on staging: the typed box only).
  meetingStart: opsChatProcedure.input(z.object({ keys: z.array(z.string().max(200)).min(1).max(12), previous: z.string().max(200).optional(),
    // All live (owner-approved 2026-12-22): the keys in page order, and who is on the line first (Maya, who opens it).
    first: z.string().max(200).optional() })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const today = await morningToday(db, Date.now());
    const members = meetingMembers(today.agents, input.keys);
    if (!members.length) throw new Error("No one with an update today is in this meeting.");
    const person = (ctx as { opsCaller?: { name?: string } }).opsCaller?.name || "the office";
    const pass = createMeetingPass(person, members, Date.now(), input.first ?? null);
    // The same meeting again (the mic turned on): its answers and work stay on the screen's cards.
    const previous = input.previous ? usePass(input.previous, Date.now()) : null;
    if (previous && previous.person === person) pass.requests = [...(previous.requests ?? [])];
    return {
      pass: pass.token,
      members: members.map((member) => ({ key: member.key, name: member.name })),
      live: ENV.vapiPublicKey ? { publicKey: ENV.vapiPublicKey, squad: buildMeetingSquad(pass, meetingOrigin()) } : null,
    };
  }),
  // A typed message in the meeting. The AI first decides if it moves the meeting along (owner, 2026-12-20: no fixed
  // phrases): then the meeting gives that teammate their turn in the live call (all live, owner-approved 2026-12-22). Otherwise it's a question: to the teammate named first (or
  // @named), else whoever answered last.
  meetingAsk: opsChatProcedure.input(z.object({ pass: z.string().max(200), text: z.string().min(1).max(3500), to: z.string().max(200).optional() }))
    .mutation(async ({ input }) => {
      const pass = usePass(input.pass, Date.now());
      if (!pass) throw new Error("This meeting has ended. Start it again to keep talking.");
      const move = await typedMove(await liveMoveDecider().catch(() => null), pass, input.text);
      if (move) return { move, key: null, name: null, text: await typedTurn(pass, move, liveFloorDeps(pass)), audio: null };
      if (input.to && pass.members.some((member) => member.key === input.to)) pass.lastKey = input.to;
      const target = addressedMember(pass.members, input.text, pass.lastKey);
      if (!target) throw new Error("No one is in this meeting.");
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const text = await relayToAgent(db, pass, target.member, target.text, liveRelayDeps());
      let audio: string | null = null;
      if (process.env.ELEVENLABS_API_KEY) {
        try { audio = (await elevenLabsSpeech(text, voiceFor(target.member.name))).toString("base64"); }
        catch (error) { console.warn("[Meeting] voice unavailable:", error instanceof Error ? error.message : error); }
      }
      return { move: null, key: target.member.key, name: target.member.name, text, audio };
    }),
  // The live cards beside the call (owner-approved 2026-12-20): the records each update and answer is about, looked up now
  // (read-only), the fixes offered and waiting for an OK, and what the teammates did during the meeting.
  meetingFeed: opsChatProcedure.input(z.object({ pass: z.string().max(200) })).query(async ({ input }) => {
    const pass = usePass(input.pass, Date.now());
    if (!pass) return { ended: true as const, updates: {}, answers: [], offers: {}, done: [] };
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    return { ended: false as const, ...await meetingFeed(db, pass, Date.now()) };
  }),
  // A teammate's update started in the meeting (owner-approved 2026-12-21): the server gives them the floor and hands
  // them the live call itself, then waits for Vapi to show them on the line. ok false: the handover couldn't be confirmed.
  meetingFloor: opsChatProcedure.input(z.object({ pass: z.string().max(200), key: z.string().max(200) })).mutation(async ({ input }) => {
    const pass = usePass(input.pass, Date.now());
    if (!pass) return { ok: false as const, text: null };
    const result = await giveFloor(pass, input.key, null, liveFloorDeps(pass));
    return { ok: result.ok, text: result.text };
  }),
  meetingEnd: opsChatProcedure.input(z.object({ pass: z.string().max(200) })).mutation(({ input }) => {
    endMeetingPass(input.pass);
    return { ended: true as const };
  }),
});

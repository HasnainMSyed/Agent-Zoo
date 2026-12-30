// Mail between agents. A letter is saved first and delivered when its receiver is free, so nothing
// is lost if the receiver is busy, asleep or the app closes. Agents write within their crew (crews.ts);
// the user can write to anyone in the project.

import { HOW_TO_CHOOSE, experience, favouriteLine, modelLine } from "@shared/choosing";
import { randomUUID } from "node:crypto";
import type { AgentId } from "@shared/events";
import type { Letter, LetterKind, NewLetter, Party } from "@shared/mail";
import { budgetLines, budgetNote, useOrder } from "@shared/budget";
import { envelope, parseEnvelopes, type Person } from "@shared/together";
import type { ZooCore } from "./core";
import type { ToolContext } from "./mcp-server";

const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];
const KINDS: LetterKind[] = ["note", "question", "handoff", "status"];
const MAX_BODY = 40_000;
const KEEP = 2000;
/** Tools answer within 45 seconds (docs/TOGETHER.md). */
const WAIT_MS = 40_000;
/** One session can't flood the others. */
const PER_10_MIN = 40;
/** Urgent letters don't wait for anyone's OK, so an agent only gets a few. */
const URGENT_PER_10_MIN = 3;

const text = (v: unknown, name: string, max: number, needed = false): string | undefined => {
  if (v === undefined || v === null || v === "") { if (needed) throw new Error(`"${name}" is missing.`); return undefined; }
  if (typeof v !== "string") throw new Error(`"${name}" must be text.`);
  if (v.length > max) throw new Error(`"${name}" is too long (${v.length} characters; the limit is ${max}). Put long material in a file and name the file.`);
  if (needed && !v.trim()) throw new Error(`"${name}" is empty.`);
  return v;
};

export function addMail(core: ZooCore) {
  core.defaults({ mailDelivery: "auto", mailWakes: true });
  const store = core.store<{ letters: Letter[] }>("mail", { letters: [] });
  const letters = () => store.value.letters;
  const byId = (id: string | undefined) => letters().find((l) => l.id === id);
  const waiters = new Map<string, (answer: Letter) => void>(); // question id → an agent waiting inside zoo_ask
  const reading = new Map<string, string>(); // session id → the question it's working on now
  const lastWords = new Map<string, string>(); // session id → its last message this turn
  const sent = new Map<string, number[]>(), hurried = new Map<string, number[]>();

  const changed = () => {
    if (letters().length > KEEP) store.value.letters = letters().filter((l, i, all) => i >= all.length - KEEP || l.state === "waiting" || l.state === "review");
    store.save();
    core.tell("mail:changed", letters());
    needs();
  };
  const needs = () => {
    core.needs("mail", letters().filter((l) => l.state === "review" || (l.unread && l.kind === "question")).map((l) => ({
      id: l.id, sessionId: person(l.from)?.sessionId, pane: "mail" as const,
      title: l.state === "review" ? `Letter from ${l.from.handle} to ${l.to.handle}` : `${l.from.handle} asks you`, detail: l.subject ?? l.body.slice(0, 80),
      level: l.state !== "review" ? 0 as const : l.urgent ? 2 as const : 3 as const, at: l.at,
    })));
  };
  const party = (p: Person): Party => ({ handle: p.handle, agent: p.agent, key: p.key, sessionId: p.sessionId });
  /** Whoever the letter names, as they are now (sessions get new ids when the app restarts). */
  const person = (p: Party): Person | undefined => (p.key ? core.byKey(p.key) : undefined) ?? (p.sessionId ? core.me(p.sessionId) : undefined);

  function receivers(project: string, to: string, self?: Person, crew?: string, answer = false): { people: Person[]; group?: string } {
    const name = to.trim().toLowerCase();
    // An answer goes back to whoever wrote, also when the user has moved one of them since.
    const others = self && !answer ? core.crews.mates(self) : crew ? core.crews.members(project, crew) : core.people(project).filter((p) => p.sessionId !== self?.sessionId || !self);
    const awake = others.filter((p) => p.status !== "asleep");
    const group = name === "@all" ? awake : name === "@idle" ? awake.filter((p) => p.status === "idle") : AGENTS.includes(name.slice(1) as AgentId) && name[0] === "@" ? awake.filter((p) => p.agent === name.slice(1)) : undefined;
    if (group) {
      if (!group.length) throw new Error(`Nobody${self ? " in your crew" : ""} matches ${name} right now.`);
      return { people: group, group: name };
    }
    const one = core.find(project, name);
    if (one && one.sessionId && one.sessionId === self?.sessionId) throw new Error("That's you. Write to someone else.");
    const writeTo = others.length ? `You can write to: ${others.slice(0, 20).map((p) => p.handle).join(", ")}.` : self ? "Nobody else is in your crew yet." : "Nobody else is here.";
    if (!one) throw new Error(`There is no ${to} in this project. ${writeTo}`);
    if (self && !answer && !others.some((p) => p.handle === one.handle)) throw new Error(`${one.handle} works in another crew, so you can't write to it. ${writeTo} The user can put you in one crew in the Mailroom.`);
    return { people: [one] };
  }

  /** Writes a letter (or one copy per receiver) and sends it on its way. */
  function write(from: Party, n: NewLetter, self?: Person): Letter[] {
    const answered = n.re ? byId(n.re) : undefined;
    if (n.re && (!answered || answered.project !== n.project)) throw new Error(`There is no letter ${n.re} here.`);
    const toUser = /^@?(you|user)$/i.test(n.to.trim());
    const base = { project: n.project, re: n.re, kind: n.kind ?? "note", subject: n.subject ?? (answered?.subject ? answered.subject : undefined), body: n.body, urgent: n.urgent || undefined, at: Date.now(), from };
    const { people, group } = toUser ? { people: [undefined], group: undefined } : receivers(n.project, n.to, self, n.crew, Boolean(answered));
    const batch = group ? randomUUID().slice(0, 8) : undefined;
    const out = people.map((p): Letter => {
      const id = randomUUID().slice(0, 8);
      return { ...base, id, thread: answered?.thread ?? batch ?? id, batch, group, crew: self ? core.crews.of(self) : p && core.crews.of(p), to: p ? party(p) : { handle: "you" }, state: "waiting", unread: p ? undefined : true };
    });
    letters().push(...out);
    for (const l of out) {
      const waiting = l.re ? waiters.get(l.re) : undefined;
      if (l.to.handle === "you" && !l.to.agent) { l.state = "delivered"; fly(l); }
      else if (l.kind === "status") l.state = "posted";
      else if (from.agent && core.settings.value.mailDelivery === "review" && !l.urgent) l.state = "review";
      else if (waiting) { l.state = "delivered"; waiters.delete(l.re!); fly(l); waiting(l); }
      else deliver(l);
    }
    // An answer that waits for the user's OK hasn't arrived yet.
    if (answered?.kind === "question" && !answered.answered && out.some((l) => l.state !== "review")) answered.answered = "yes";
    changed();
    return out;
  }
  const fly = (l: Letter) => core.tell("mail:flight", { from: l.from, to: l.to, project: l.project });

  /** A question gets a turn of its own, because what the agent says then is the answer. */
  const how = (l: Letter) => ({ id: l.id, joins: l.kind !== "question", tally: l.batch });

  /** Hands a letter to its receiver's queue, waking it when needed. */
  function deliver(l: Letter) {
    const p = person(l.to);
    if (!p) { stop(l, `${l.to.handle} is gone.`); return; }
    if (p.guest) return; // terminal agents collect their mail themselves
    let id = p.sessionId;
    if (!id) {
      if (!core.settings.value.mailWakes) return; // delivered when the user opens it
      try { id = core.wake(p); } catch (err) { stop(l, (err as Error).message); return; }
      return; // opening it delivers its waiting mail (the "opened" hook)
    }
    if (core.queued(id).some((q) => q.id === l.id)) return;
    if (l.urgent && core.state(id)?.running && !core.me(id)?.status.startsWith("waiting")) {
      core.enqueue(id, wrap(l), "mail", { front: true, ...how(l) });
      core.makeWay(id, l.id);
    } else core.enqueue(id, wrap(l), "mail", { front: l.urgent, ...how(l) });
  }

  function stop(l: Letter, why: string) {
    l.state = "stopped"; l.why = why;
    if (l.kind === "question") noAnswer(l, why);
  }
  /** The asker shouldn't wait for an answer that can't come. */
  function noAnswer(q: Letter, why: string, send = true) {
    if (q.answered) return;
    q.answered = "no";
    const note: Letter = { id: randomUUID().slice(0, 8), project: q.project, thread: q.thread, re: q.id, from: q.to, to: q.from, kind: "note", subject: q.subject, body: `No answer: ${why}`, at: Date.now(), state: "waiting", fromChat: true };
    letters().push(note);
    const waiting = waiters.get(q.id);
    if (waiting) { waiters.delete(q.id); note.state = "delivered"; waiting(note); }
    else if (q.from.agent) { if (send) deliver(note); } else { note.state = "delivered"; note.unread = true; }
  }

  const wrap = (l: Letter) => envelope("mail", {
    id: l.id, from: l.from.handle, agent: l.from.agent, type: l.kind, subject: l.subject, re: l.re, group: l.group, urgent: l.urgent ? "yes" : undefined,
    how: l.kind === "question" ? "Someone is waiting for your answer. Answer with zoo_reply, or just write it as your final message: that is sent back for you."
      : l.urgent ? "Your turn was ended early for this, after the step you were on. Deal with it, then carry on with what you were doing."
      : "No answer is needed unless the letter asks for one. Write back with zoo_reply.",
  }, l.body);

  /** Letters still on their way to someone who's just been opened. */
  const waitingFor = (id: string) => {
    const me = core.me(id);
    if (me) for (const l of letters().filter((x) => x.state === "waiting" && person(x.to)?.sessionId === id)) deliver(l);
  };

  core.on("opened", (id) => { needs(); setTimeout(() => { if (core.isOpen(id)) waitingFor(id); }, 300); });
  core.on("delivered", (item) => {
    const l = item.source === "mail" ? byId(item.id) : undefined;
    if (!l) return;
    l.state = "delivered";
    if (l.kind === "question") reading.set(item.sessionId, l.id);
    fly(l);
    changed();
  });
  core.on("dropped", (item) => {
    const l = item.source === "mail" ? byId(item.id) : undefined;
    if (l?.state === "waiting") { stop(l, "It was taken off the queue."); changed(); }
  });
  core.on("event", (id, e) => {
    if (e.kind === "turn.started") lastWords.delete(id);
    // Whatever the user says next isn't about the letter any more.
    if (e.kind === "user.message" && !parseEnvelopes(e.text).some((x) => x.attrs.id === reading.get(id))) reading.delete(id);
    if (e.kind === "message.done" && !e.parentToolId && e.text.trim()) lastWords.set(id, e.text);
    if (e.kind === "session.started" || e.kind === "turn.done") lasting(id);
    if (e.kind !== "turn.done" && e.kind !== "exited") return;
    const q = byId(reading.get(id));
    if (!q) return;
    if (e.kind === "exited" || !e.ok) { reading.delete(id); noAnswer(q, `${q.to.handle} was stopped before it answered.`); changed(); return; }
    reading.delete(id);
    if (q.answered || answerInReview(q)) return;
    const words = lastWords.get(id);
    if (!words) { noAnswer(q, `${q.to.handle} finished without saying anything.`); changed(); return; }
    const [answer] = write(q.to, { project: q.project, to: address(q.from), body: words.slice(0, MAX_BODY), re: q.id }, core.me(id));
    if (answer) { answer.fromChat = true; changed(); }
  });
  let closing = false;
  core.on("shutdown", () => { closing = true; });
  core.on("closed", (id) => {
    const q = byId(reading.get(id));
    reading.delete(id); lastWords.delete(id);
    // While the app quits nobody may be woken: the next launch tells the asker instead.
    if (q && !closing && !q.answered && !answerInReview(q)) { noAnswer(q, `${q.to.handle} was closed before it answered.`); changed(); }
  });
  /** Someone answered, but the user hasn't let the answer through yet. */
  const answerInReview = (q: Letter) => letters().some((l) => l.re === q.id && l.state === "review");

  /** Once a new conversation has its lasting id, letters to and from it remember that. */
  function lasting(id: string) {
    const key = core.me(id)?.key;
    if (key) for (const l of letters()) for (const p of [l.from, l.to]) if (p.sessionId === id && !p.key) p.key = key;
  }
  /** How to write back to someone: a handle can change, a saved identity can't. */
  const address = (p: Party) => (p.agent ? person(p)?.handle ?? p.handle : "you");

  // ---- What agents can do ----

  const caller = (ctx: ToolContext): Person => { const me = core.me(ctx.caller); if (!me) throw new Error(ctx.caller.startsWith("guest-") ? "Call zoo_join first, with the folder you work in." : "This session isn't open in Agent Zoo any more."); return me; };
  const paced = (ctx: ToolContext) => {
    const now = Date.now(), recent = (sent.get(ctx.caller) ?? []).filter((t) => now - t < 600_000);
    if (recent.length >= PER_10_MIN) throw new Error("You've sent a lot of letters in the last few minutes. Carry on with your own work and write again later.");
    sent.set(ctx.caller, [...recent, now]);
  };
  /** Whether this one may still be urgent. Beyond a few it goes as an ordinary letter, and the sender is told. */
  const urgent = (ctx: ToolContext, asked: unknown): boolean => {
    if (asked !== true) return false;
    const now = Date.now(), recent = (hurried.get(ctx.caller) ?? []).filter((t) => now - t < 600_000);
    if (recent.length >= URGENT_PER_10_MIN) return false;
    hurried.set(ctx.caller, [...recent, now]);
    return true;
  };
  const calmed = (asked: unknown, n: NewLetter) => (asked === true && !n.urgent ? ["Sent as an ordinary letter: you've marked several as urgent in the last few minutes."] : []);
  const track = (l: Letter) => ({ review: "waits for the user's OK", waiting: person(l.to)?.guest ? "waiting to be collected" : { running: "arrives when its current turn ends", waiting: "arrives when it's free", terminal: "arrives when it's back in the Chat view", asleep: "arrives when it wakes up", idle: "on its way" }[person(l.to)?.status ?? "idle"], delivered: "delivered", posted: "posted in the Mailroom", stopped: l.why ?? "stopped" })[l.state];
  /** What the sender should know about the receivers' plan limits. */
  const budget = (list: Letter[]) => {
    const agents = new Set(list.filter((l) => l.state === "waiting" || l.state === "review").flatMap((l) => l.to.agent ?? []));
    return [...agents].flatMap((a) => budgetNote(core.usage(), a, core.settings.value.limitWaits) ?? []);
  };
  const show = (l: Letter) => `[${l.id}] ${l.kind} from ${l.from.handle} to ${l.group ?? l.to.handle}${l.subject ? ` · ${l.subject}` : ""}${l.re ? ` · answers ${l.re}` : ""}\n${l.body}`;

  /** Waits a little for the answer to a question; the letter arrives by itself later otherwise. */
  function answerTo(q: Letter, ctx: ToolContext, ms: number): Promise<Letter | undefined> {
    return new Promise((resolve) => {
      const done = (l?: Letter) => { clearTimeout(timer); ctx.signal.removeEventListener("abort", hangUp); if (!l) waiters.delete(q.id); resolve(l); };
      const hangUp = () => done();
      const timer = setTimeout(done, ms);
      ctx.signal.addEventListener("abort", hangUp);
      waiters.set(q.id, done);
    });
  }

  core.tool({
    name: "zoo_people", guests: true,
    description: "Lists your crew (the agents you work with), with the name to write to, what each is working on and whether it's free. Also shows how much of each provider's plan limit is used and when it resets: which models there are and how to choose: look here before you hand out work.",
    input: { type: "object", properties: {} },
    async run(_args, ctx) {
      const me = caller(ctx);
      // A list that has to be asked for isn't waited for long.
      const models = await Promise.all(AGENTS.map(async (a) => modelLine(a, await Promise.race([core.models(a), new Promise<[]>((r) => setTimeout(() => r([]), 3000).unref())]).catch(() => []))));
      const list = core.crews.mates(me), lead = core.crews.of(me);
      const elsewhere = core.people(me.project).filter((p) => p.sessionId && p.handle !== me.handle && !list.some((x) => x.handle === p.handle)).length;
      void core.freshUsage();
      const order = useOrder(core.usage());
      return [`You are ${me.handle}${list.length ? `, in ${lead === me.handle ? "your own" : `${lead}'s`} crew` : ""}.`, ...(list.length ? list.slice(0, 40).map((p) => `${p.handle} (${[p.agent, p.status, ...experience(p), ...(p.parent ? [`helper of ${p.parent}`] : [])].join(", ")}): ${p.title}`) : ["Nobody else is in your crew yet."]),
        ...(elsewhere ? [`${elsewhere} more ${elsewhere === 1 ? "agent is" : "agents are"} open here in other crews; you can't write to them.`] : []),
        "You can also write to \"you\" (the user), or to your crew with @all, @idle, @claude, @codex, @grok or @gemini.",
        "", "Plan limits (each is shared by all of that provider's sessions):", ...budgetLines(core.usage()),
        ...(order.length ? ["", "Who to use now, best first:", ...order.map((l, i) => `${i + 1}. ${l}`),
          "What isn't used before a reset is lost. So among agents that suit a task, take the one higher up, and where a week is about to expire go for stronger models, more effort, helpers side by side and a second look. Never make up work for it. Plan big tasks for one that's nearly used up for after its reset."] : []),
        "", "Models for a new helper (leave the model out for the agent's default):", ...models.filter((m) => m !== undefined), HOW_TO_CHOOSE, favouriteLine(core.settings.value.favourites) ?? ""].join("\n").trimEnd();
    },
  });
  core.tool({
    name: "zoo_send_mail", guests: true,
    description: "Sends a letter to another agent in your crew. It arrives when the receiver's current turn ends, and reading it costs the receiver a turn: write to @all only when everyone needs it. Use it to share findings or hand something over; use zoo_ask when you need an answer.",
    input: { type: "object", required: ["to", "body"], properties: {
      to: { type: "string", description: "A name from zoo_people, \"you\" for the user, or a group: @all, @idle, @claude, @codex, @grok, @gemini" },
      subject: { type: "string", description: "A few words" }, body: { type: "string" },
      type: { type: "string", enum: ["note", "handoff", "status"], description: "handoff: the receiver takes over the work. status: only shown in the Mailroom, interrupts nobody. Default: note" },
      urgent: { type: "boolean", description: "Ends the receiver's turn after the step it is on. It never waits for the user's OK, a pause or a plan limit, so use it only when waiting would do harm or waste a lot of work, such as someone about to overwrite your files." },
    } },
    run(args, ctx) {
      const me = caller(ctx);
      const kind = (args.type ?? "note") as LetterKind;
      if (!KINDS.includes(kind) || kind === "question") throw new Error("\"type\" is note, handoff or status. To ask something, use zoo_ask.");
      const n: NewLetter = { project: me.project, to: text(args.to, "to", 60, true)!, body: text(args.body, "body", MAX_BODY, true)!, subject: text(args.subject, "subject", 120), kind, urgent: false };
      paced(ctx);
      n.urgent = urgent(ctx, args.urgent);
      const out = write(party(me), n, me);
      return [...out.map((l) => `Letter ${l.id} to ${l.to.handle}: ${track(l)}.`), ...calmed(args.urgent, n), ...budget(out)].join("\n");
    },
  });
  core.tool({
    name: "zoo_ask", guests: true,
    description: "Asks another agent in your crew (or the user) a question. Waits up to 40 seconds for the answer. If it takes longer, end your turn: the answer arrives as a letter and wakes you.",
    input: { type: "object", required: ["to", "question"], properties: { to: { type: "string", description: "A name from zoo_people, or \"you\" for the user" }, subject: { type: "string" }, question: { type: "string" }, urgent: { type: "boolean", description: "Ends the receiver's turn after the step it is on. Rarely right." } } },
    async run(args, ctx) {
      const me = caller(ctx);
      const n: NewLetter = { project: me.project, to: text(args.to, "to", 60, true)!, body: text(args.question, "question", MAX_BODY, true)!, subject: text(args.subject, "subject", 120), kind: "question", urgent: false };
      paced(ctx);
      n.urgent = urgent(ctx, args.urgent);
      const sentNow = write(party(me), n, me);
      const q = sentNow[0]!;
      if (sentNow.length > 1) return `Asked ${sentNow.length} agents. End your turn when you have nothing else to do: each answer arrives as a letter.`;
      if (q.state === "stopped") throw new Error(q.why);
      const answer = await answerTo(q, ctx, WAIT_MS);
      if (answer) return `Answer from ${answer.from.handle}:\n${answer.body}`;
      return `No answer yet (${track(q)}). Carry on with something else, or end your turn: the answer arrives as a letter and wakes you.${budget([q]).map((s) => ` ${s}`).join("")}`;
    },
  });
  core.tool({
    name: "zoo_reply", guests: true,
    description: "Answers a letter you received.",
    input: { type: "object", required: ["id", "body"], properties: { id: { type: "string", description: "The letter's id" }, body: { type: "string" } } },
    run(args, ctx) {
      const me = caller(ctx);
      const l = byId(text(args.id, "id", 40, true));
      if (!l || l.project !== me.project || hidden(l, me) || (person(l.to)?.handle ?? l.to.handle) !== me.handle) throw new Error("You haven't received a letter with that id. zoo_read_mail lists yours.");
      paced(ctx);
      const [r] = write(party(me), { project: me.project, to: address(l.from), body: text(args.body, "body", MAX_BODY, true)!, re: l.id }, me);
      return `Your answer to ${r!.to.handle}: ${track(r!)}.`;
    },
  });
  /** A letter the user hasn't let through is nobody's business but the sender's. */
  const hidden = (l: Letter, me: Person) => (l.state === "review" || l.state === "stopped") && (person(l.from)?.handle ?? l.from.handle) !== me.handle;
  /** Written in this one's crew. */
  const ours = (l: Letter, me: Person) => l.project === me.project && (l.crew === undefined || (core.find(l.project, l.crew) ? core.crews.of(core.find(l.project, l.crew)!) : l.crew) === core.crews.of(me));
  core.tool({
    name: "zoo_read_mail", guests: true,
    description: "Shows your recent letters, or one conversation in full. New letters are delivered to you by themselves, so there's no need to check for them.",
    input: { type: "object", properties: { id: { type: "string", description: "A letter's id: shows its whole conversation" } } },
    async run(args, ctx) {
      const me = caller(ctx);
      const mine = (l: Letter) => l.project === me.project && [l.from, l.to].some((p) => (person(p)?.handle ?? p.handle) === me.handle && p.agent);
      const id = text(args.id, "id", 40);
      if (id) {
        const one = byId(id);
        const list = one ? letters().filter((l) => l.thread === one.thread && !hidden(l, me)) : [];
        if (!one || one.project !== me.project || !list.some((l) => mine(l) || (l.state === "posted" && ours(l, me)))) throw new Error("There is no letter of yours with that id.");
        return list.slice(-30).map(show).join("\n\n");
      }
      // A terminal agent has no other way to get its mail.
      const fresh = me.guest ? letters().filter((l) => l.state === "waiting" && person(l.to)?.key === me.key) : [];
      if (fresh.length) { fresh.forEach((l) => { l.state = "delivered"; fly(l); }); changed(); return fresh.map(show).join("\n\n"); }
      const list = letters().filter((l) => (mine(l) && !hidden(l, me)) || (l.state === "posted" && ours(l, me))).slice(-15);
      return list.length ? list.map((l) => `${show({ ...l, body: l.body.length > 300 ? `${l.body.slice(0, 300)}…` : l.body })}\n(${track(l)})`).join("\n\n") : "No letters yet.";
    },
  });

  // ---- What the user can do ----

  core.handle("mail:list", ({ project }) => letters().filter((l) => !project || l.project === project));
  core.handle("mail:send", (n) => {
    const kind = KINDS.includes(n.kind as LetterKind) ? n.kind : "note";
    return write({ handle: "you" }, { ...n, kind, body: text(n.body, "Letter", MAX_BODY, true)!, subject: text(n.subject, "Subject", 120) });
  });
  core.handle("mail:review", ({ id, ok, reason }) => {
    const l = byId(id);
    if (l?.state !== "review") return;
    const q = byId(l.re), open = q?.kind === "question" && !q.answered;
    if (ok) {
      const waiting = l.re ? waiters.get(l.re) : undefined;
      if (open) q!.answered = "yes";
      if (waiting) { waiters.delete(l.re!); l.state = "delivered"; fly(l); waiting(l); }
      else { l.state = "waiting"; deliver(l); }
    } else {
      stop(l, `The user didn't let this letter through${reason?.trim() ? `: ${reason.trim().slice(0, 500)}` : "."}`);
      if (open) noAnswer(q!, "the user didn't let the answer through.");
    }
    changed();
  });
  core.handle("mail:read", ({ thread }) => { let any = false; for (const l of letters()) if (l.thread === thread && l.unread) { l.unread = undefined; any = true; } if (any) changed(); });
  core.handle("mail:delete", ({ thread }) => {
    const gone = letters().filter((l) => l.thread === thread);
    store.value.letters = letters().filter((l) => l.thread !== thread);
    for (const l of gone) core.unqueue(l.id);
    changed();
  });

  // Whoever was working on a question when the app closed won't answer it by itself any more.
  // The asker reads that when it's opened again. Terminal agents may still answer.
  let lost = false;
  for (const q of letters().filter((l) => l.kind === "question" && l.state === "delivered" && !l.answered && l.to.agent && !l.to.key?.startsWith("guest:")))
    if (!answerInReview(q)) { noAnswer(q, `Agent Zoo was closed before ${q.to.handle} answered.`, false); lost = true; }
  if (lost) store.save();
  needs();
}

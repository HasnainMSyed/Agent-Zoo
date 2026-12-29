// Who works with whom. Crews form by themselves; the user can move people (see shared/crews.ts).

import { crewKey, crewOf, type CrewState, type PausedCrew } from "@shared/crews";
import type { Person } from "@shared/together";
import type { ZooCore } from "./core";
import type { JsonStore } from "./store";

export class Crews {
  private store: JsonStore<Pick<CrewState, "moved" | "always">>;
  private paused: PausedCrew[] = [];

  constructor(private core: ZooCore) {
    this.store = core.store("crews", { moved: {}, always: [] });
    this.tidy();
    core.on("closed", () => this.tidy());
    core.handle("crews:state", () => this.state());
    core.handle("crews:move", ({ project, handle, crew }) => {
      const p = core.find(project, String(handle)), lead = crew === undefined ? p : core.find(project, String(crew));
      if (!p || !lead) throw new Error("That agent isn't here any more.");
      // Always under a crew's lead, so nobody can end up in a circle.
      const to = lead === p || lead.handle === p.handle ? p.handle : this.of(lead);
      if (to === this.of(p) && to !== p.handle) return;
      this.store.value.moved[crewKey(p.project, p.handle)] = to;
      this.changed();
      core.pump();
    });
  }

  /** The lead of someone's crew. */
  of(p: Person) { return crewOf(this.core.people(p.project), this.store.value.moved, p); }
  key(p: Person) { return crewKey(p.project, this.of(p)); }
  /** Everyone in the same crew, without the one who asks. */
  mates(me: Person) {
    const all = this.core.people(me.project), crew = this.of(me);
    return all.filter((p) => p.handle !== me.handle && crewOf(all, this.store.value.moved, p) === crew);
  }
  members(project: string, crew: string) {
    const all = this.core.people(project);
    return all.filter((p) => crewOf(all, this.store.value.moved, p) === crew);
  }
  isAlways(key: string) { return this.store.value.always.includes(key); }
  setAlways(key: string, on: boolean) {
    this.store.value.always = [...this.store.value.always.filter((k) => k !== key), ...(on ? [key] : [])];
    this.changed();
  }
  setPaused(list: PausedCrew[]) {
    if (JSON.stringify(list) === JSON.stringify(this.paused)) return;
    this.paused = list;
    this.core.tell("crews:state", this.state());
    this.core.needs("crews", list.map((c) => ({
      id: crewKey(c.project, c.crew), sessionId: this.core.find(c.project, c.crew)?.sessionId, pane: "mail",
      title: `${c.crew}'s crew has paused`, detail: `After ${c.count} letters without you. ${c.waiting} waiting.`,
    })));
  }

  private state(): CrewState { return { ...this.store.value, paused: this.paused }; }
  private changed() { this.store.save(); this.core.tell("crews:state", this.state()); }
  /** A handle can be given to someone new once its owner is gone; the new one starts fresh. */
  private tidy() {
    const known = new Set(this.core.people().map((p) => crewKey(p.project, p.handle)));
    const { moved, always } = this.store.value;
    const stale = Object.keys(moved).filter((k) => !known.has(k)), kept = always.filter((k) => known.has(k));
    if (!stale.length && kept.length === always.length) return;
    for (const k of stale) delete moved[k];
    this.store.value.always = kept;
    this.changed();
  }
}

// Puts the pieces together. Each feature is one module; they only talk through ZooCore.

import { addAutomation } from "./automation";
import { addConversation } from "./conversation";
import { ZooCore, type Sessions } from "./core";
import { addHelpers } from "./helpers";
import { addMail } from "./mail";
import { addModels } from "./models";
import { addRemote } from "./remote";

export function createZoo(dir: string, sessions: Sessions, toPage: (name: string, payload: unknown) => void): ZooCore {
  const core = new ZooCore(dir, sessions, toPage);
  core.models = addModels(core);
  addMail(core);
  addHelpers(core);
  addConversation(core);
  addAutomation(core);
  addRemote(core);
  return core;
}

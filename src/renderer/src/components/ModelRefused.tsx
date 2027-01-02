// The card in the chat when a provider won't run the chosen model.

import { createContext, useContext } from "react";
import type { ModelOption } from "@shared/commands";
import type { ModelRefusal } from "@shared/model-refused";
import { modelInUse } from "@shared/commands";

export interface ModelHelp {
  agent: string; plan?: string; models: ModelOption[];
  /** The refusal that can still be acted on: nothing was sent since. */
  open?: string;
  /** Switches, and sends your last message again when it was yours. */
  use: (model: string) => void;
  resends: boolean;
}
export const ModelHelpContext = createContext<ModelHelp | null>(null);

export function ModelRefused({ id, refusal, message }: { id: string; refusal: ModelRefusal; message: string }) {
  const help = useContext(ModelHelpContext);
  const named = (m?: string) => (m && help ? modelInUse(help.models, m)?.label : undefined) ?? m;
  const name = named(refusal.model) ?? "This model", agent = help?.agent ?? "The agent";
  const others = (help?.models ?? []).filter((m) => m.id !== refusal.model && m.fullName !== refusal.model);
  const best = others.find((m) => m.isDefault) ?? others[0];
  return (
    <div className="model-refused" role="alert">
      <strong>{refusal.plan ? `${name} isn't available on your plan` : `${agent} doesn't offer ${name}`}</strong>
      <p>{refusal.plan
        ? `${agent} didn't accept it${help?.plan ? ` with ${help.plan}` : " with your account"}, so your message got no answer. Nothing is broken: pick another model and carry on.`
        : "It may have been renamed or retired, or not be part of your plan. Nothing is broken: pick another model and carry on."}</p>
      {help?.open === id && best && (
        <div className="model-refused-do">
          <button className="btn-small primary" onClick={() => help.use(best.id)}>{help.resends ? `Send again with ${best.label}` : `Use ${best.label}`}</button>
          {others.length > 1 && (
            <select className="text-input" aria-label="Use another model" value="" onChange={(e) => e.target.value && help.use(e.target.value)}>
              <option value="">Another model…</option>
              {others.filter((m) => m !== best).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          )}
        </div>
      )}
      <details><summary>What {agent} said</summary><span>{message}</span></details>
    </div>
  );
}

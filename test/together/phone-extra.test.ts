import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
it("serves every element the phone page's script asks for", () => {
  const page = readFileSync("src/main/together/phone/page.html", "utf8"), script = readFileSync("src/main/together/phone/app.js", "utf8");
  for (const [, id] of script.matchAll(/\$\("([\w-]+)"\)/g)) expect(page).toContain(`id="${id}"`);
});

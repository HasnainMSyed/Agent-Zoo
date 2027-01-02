import { describe, expect, it } from "vitest";
import { matchProviderLink } from "../src/shared/provider-links";
import { rehypeProviderLinks } from "../src/renderer/src/components/Markdown";

describe("matchProviderLink", () => {
  it("matches official https links for supported provider artifacts, projects, Gems, and shares", () => {
    expect(matchProviderLink("https://claude.ai/artifacts/abc-123")).toEqual({
      url: "https://claude.ai/artifacts/abc-123", host: "claude.ai", kind: "Claude artifact",
    });
    expect(matchProviderLink("https://claude.ai/public/artifacts/abc-123")).toEqual({
      url: "https://claude.ai/public/artifacts/abc-123", host: "claude.ai", kind: "Claude artifact",
    });
    expect(matchProviderLink("https://claude.ai/code/artifacts/abc-123")).toEqual({
      url: "https://claude.ai/code/artifacts/abc-123", host: "claude.ai", kind: "Claude artifact",
    });
    expect(matchProviderLink("https://claude.ai/project/p-123")).toEqual({
      url: "https://claude.ai/project/p-123", host: "claude.ai", kind: "Claude project",
    });
    expect(matchProviderLink("https://chatgpt.com/g/g-p-67a1b2c3-agent-zoo/project")).toEqual({
      url: "https://chatgpt.com/g/g-p-67a1b2c3-agent-zoo/project", host: "chatgpt.com", kind: "ChatGPT project",
    });
    expect(matchProviderLink("https://chatgpt.com/share/67a1b2c3-def")).toEqual({
      url: "https://chatgpt.com/share/67a1b2c3-def", host: "chatgpt.com", kind: "ChatGPT shared chat",
    });
    expect(matchProviderLink("https://grok.com/project/xyz")).toEqual({
      url: "https://grok.com/project/xyz", host: "grok.com", kind: "Grok project",
    });
    expect(matchProviderLink("https://grok.com/share/xyz")).toEqual({
      url: "https://grok.com/share/xyz", host: "grok.com", kind: "Grok shared chat",
    });
    expect(matchProviderLink("https://gemini.google.com/gem/my-gem")).toEqual({
      url: "https://gemini.google.com/gem/my-gem", host: "gemini.google.com", kind: "Gemini Gem",
    });
    expect(matchProviderLink("https://gemini.google.com/u/1/share/abc123")).toEqual({
      url: "https://gemini.google.com/u/1/share/abc123", host: "gemini.google.com", kind: "Gemini shared chat",
    });
  });

  it("rejects lookalike hosts, subdomains, http, userinfo, custom ports, and unrelated paths", () => {
    const rejected = [
      "http://claude.ai/artifacts/abc-123",
      "javascript:alert(1)",
      "https://claude.ai.evil.com/artifacts/abc-123",
      "https://evil-claude.ai/artifacts/abc-123",
      "https://sub.claude.ai/artifacts/abc-123",
      "https://www.chatgpt.com/share/abc",
      "https://claude.ai./artifacts/abc-123",
      "https://claude.ai@evil.com/artifacts/abc-123",
      "https://user:pass@claude.ai/artifacts/abc-123",
      "https://claude.ai:8443/artifacts/abc-123",
      "https://xn--claud-pta.ai/artifacts/abc-123",
      "https://gemini.google.com.evil.org/gem/abc",
      "https://grok.com.attacker.net/share/abc",
      "https://chatgpt.com/g/g-12345",
      "https://chatgpt.com/c/12345",
      "https://claude.ai/",
      "https://claude.ai/settings",
      "https://example.com/artifacts/abc",
    ];
    for (const url of rejected) {
      expect(matchProviderLink(url), url).toBeNull();
    }
  });
});

describe("rehypeProviderLinks", () => {
  const linkNode = (href: string, label = href) => ({
    type: "element", tagName: "a", properties: { href }, children: [{ type: "text", value: label }],
  });

  it("replaces a bare provider link on its own line with zoo-provider-link", () => {
    const tree = {
      type: "root",
      children: [{ type: "element", tagName: "p", children: [linkNode("https://claude.ai/artifacts/a1")] }],
    };
    rehypeProviderLinks()(tree);
    expect(tree.children).toEqual([
      { type: "element", tagName: "zoo-provider-link", properties: { "data-url": "https://claude.ai/artifacts/a1" }, children: [] },
    ]);
  });

  it("splits a multi-line paragraph when a bare provider link sits on its own line", () => {
    const tree = {
      type: "root",
      children: [{
        type: "element", tagName: "p", children: [
          { type: "text", value: "Here it is:\n" },
          linkNode("https://grok.com/share/s1"),
          { type: "text", value: "\nLet me know." },
        ],
      }],
    };
    rehypeProviderLinks()(tree);
    expect(tree.children.map((c: { tagName?: string }) => c.tagName)).toEqual(["p", "zoo-provider-link", "p"]);
  });

  it("leaves inline links, labelled links, and code blocks untouched", () => {
    const inline = {
      type: "root",
      children: [{
        type: "element", tagName: "p", children: [
          { type: "text", value: "See " },
          linkNode("https://claude.ai/artifacts/a1"),
        ],
      }],
    };
    rehypeProviderLinks()(inline);
    expect(inline.children[0]!.tagName).toBe("p");

    const labelled = {
      type: "root",
      children: [{ type: "element", tagName: "p", children: [linkNode("https://claude.ai/artifacts/a1", "My artifact")] }],
    };
    rehypeProviderLinks()(labelled);
    expect(labelled.children[0]!.tagName).toBe("p");
  });
});

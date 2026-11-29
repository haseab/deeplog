// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mergeAttributes } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { descriptionMarkdownToHtml } from "./description-markdown";

describe("editor dependency security", () => {
  it("does not turn JSON prototype keys into executable DOM attributes", () => {
    const untrusted = JSON.parse('{"__proto__":{"onerror":"alert(1)","src":"invalid://example","data-inherited":"unsafe"}}');
    const attributes = mergeAttributes({ title: "Example image" }, untrusted);
    const { dom } = DOMSerializer.renderSpec(document, ["img", attributes]);
    const image = dom as HTMLImageElement;
    expect(image.getAttribute("title")).toBe("Example image");
    expect(image.getAttribute("onerror")).toBeNull();
    expect(image.getAttribute("src")).toBeNull();
    expect(image.getAttribute("data-inherited")).toBeNull();
  });

  it("retains Markdown formatting while rendering embedded HTML as text", () => {
    const html = descriptionMarkdownToHtml('**Example** [reference](https://example.com)\n<script>alert(1)</script>');
    const target = document.createElement("div");
    target.innerHTML = html;
    expect(target.querySelector("strong")?.textContent).toBe("Example");
    expect(target.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(target.querySelector("script")).toBeNull();
    expect(target.textContent).toContain("<script>alert(1)</script>");
  });
});

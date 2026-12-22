import DOMPurify from "dompurify";
import { Marked } from "marked";

// HTML in an answer is text like any other, except the line break models use
// inside tables.
const marked = new Marked({
  renderer: {
    html: ({ text }) =>
      /^<br\s*\/?>$/i.test(text.trim())
        ? "<br>"
        : text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  },
});

// A model's answer as safe HTML. It may quote names and logs from the network,
// so nothing in it can load a picture, style the page or post a form.
export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(
    marked.parse(src, { gfm: true, breaks: true, async: false }),
    {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["img", "picture", "video", "audio", "source", "style", "form", "input", "button", "textarea", "select"],
      FORBID_ATTR: ["style", "class", "id", "name"],
    },
  );
}

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

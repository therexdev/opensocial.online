import { fromMarkdown } from "mdast-util-from-markdown";
import type { Root, RootContent } from "mdast";

export type LinkCandidate = { url: string; loose: boolean };

/** HTTP(S) links in CommonMark document order. Link and reference destinations are
 * explicit; loose URLs come from ordinary text, so callers still trim prose punctuation.
 * Link labels, titles, code, raw HTML, images and unreferenced definitions never count. */
export function linkCandidates(markdown: string): LinkCandidate[] {
  let tree: Root;
  try { tree = fromMarkdown(markdown); } catch { return []; }
  const definitions = new Map<string, string>();
  const define = (node: Root | RootContent) => {
    if (node.type === "definition") {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    } else if ("children" in node) for (const child of node.children) define(child);
  };
  define(tree);
  const found: LinkCandidate[] = [];
  const add = (url: string | undefined, loose: boolean) => {
    if (url && /^https?:\/\//i.test(url)) found.push({ url, loose });
  };
  const walk = (node: Root | RootContent) => {
    if (node.type === "link") add(node.url, false);
    else if (node.type === "linkReference") add(definitions.get(node.identifier), false);
    else if (node.type === "text") for (const [match] of node.value.matchAll(/https?:\/\/[^\s<>\]"']+/gi)) add(match, true);
    else if ("children" in node) for (const child of node.children) walk(child);
  };
  walk(tree);
  return found;
}

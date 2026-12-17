import { fuzzyMatch, getRecentTimers, type RecentTimerEntry } from "./recent-timers-cache";

import { readDescriptionItems, descriptionItemStart, removedDescriptionItems } from "./description-item-cache";
import { contextProjectSuggestions, descriptionEvidence } from "./description-history";
import { descriptionCompletion, descriptionSuggestions, isDescriptionSuggestion, type DescriptionCompletion } from "./description-sections";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
export { descriptionItemStart, rememberDescriptionItems } from "./description-item-cache";

export function searchDescriptionItems(query: string, limit = 20): RecentTimerEntry[] {
  return searchDescriptionSections({ activity: "", items: [], context: "", section: "item", from: 0, to: query.length, query }, limit);
}

export function searchDescriptionSections(completion: DescriptionCompletion, limit = 20): RecentTimerEntry[] {
  const candidates = new Map(readDescriptionItems(completion.section).map((item) => [item.description.toLocaleLowerCase(), item]));
  const recentTimers = getRecentTimers();
  for (const past of recentTimers) {
    const parts = descriptionSuggestions(past.description);
    const texts = completion.section === "activity" ? [parts.activity]
      : completion.section === "item" ? parts.items : [parts.context];
    for (const description of texts.filter(isDescriptionSuggestion)) {
      const key = description.toLocaleLowerCase();
      if (!candidates.has(key)) candidates.set(key, { description, usageCount: 0, firstSeenAt: 0 });
    }
  }
  const evidence = descriptionEvidence(completion);
  const contextProjects = completion.section === "context" ? contextProjectSuggestions(completion, recentTimers) : new Map<string, number[]>();
  const removed = removedDescriptionItems(completion.section);
  const query = completion.query.trim().toLocaleLowerCase();
  return [...candidates.values()].map((item) => {
    const key = item.description.toLocaleLowerCase();
    const match = fuzzyMatch(query, item.description);
    // Keep exact matches first so finishing a word does not select a different
    // suggestion when the user presses Enter.
    // Text relevance dominates context: exact > prefix > substring > fuzzy.
    // Relationship specificity comes next; frequency and selections break ties
    // within the same relationship, without mixing unrelated activity history.
    const tier = query && key === query ? 100000 : query && key.startsWith(query) ? 10000 : query && key.includes(query) ? 1000 : 0;
    const relationship = evidence.get(key);
    const boost = Math.min(30, Math.log2(1 + (relationship?.count ?? 0)) * 5)
      + Math.min(10, Math.log2(1 + item.usageCount) * 2);
    return { item, key, matches: match.matches, tier, specificity: relationship?.specificity ?? 0, score: match.score + boost };
  }).filter((result) => result.matches && !removed.has(result.key))
    .sort((a, b) => b.tier - a.tier || b.specificity - a.specificity || b.score - a.score)
    .flatMap(({ item, key }) => {
      const projects = contextProjects.get(key);
      return (projects?.length ? projects : [null]).map(projectId => ({
        id: 0, description: item.description, projectId, tagIds: [], usageCount: item.usageCount,
      }));
    })
    .slice(0, limit)
    .map((item, id) => ({ ...item, id }));
}

// Map plain-text offsets back to document positions, preserving marks and block
// boundaries. A ProseMirror paragraph boundary occupies more than one position.
export function documentDescriptionCompletion(doc: ProseMirrorNode, caret: number) {
  let text = "";
  let seenBlock = false;
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (seenBlock) { text += "\n"; positions.push(pos - 1); }
      seenBlock = true;
    }
    if (node.isText) {
      const value = node.text ?? "";
      text += value;
      for (let i = 0; i < value.length; i++) positions.push(pos + i);
    } else if (node.isLeaf && node.isInline) {
      text += node.type.name === "hardBreak" ? "\n" : "\ufffc";
      positions.push(pos);
    }
  });
  const offset = positions.findIndex((position) => position >= caret);
  const cursor = offset < 0 ? text.length : offset;
  // A paragraph split leaves the caret before the untouched suffix. An empty
  // query here would offer the whole history and replace that suffix on Enter.
  if (text[cursor - 1] === "\n") return null;
  const completion = descriptionCompletion(text, cursor);
  if (!completion) return null;
  return { ...completion, from: positions[completion.from] ?? doc.content.size - 1,
    to: positions[completion.to] ?? doc.content.size - 1 };
}

// Offsets are local to a text block, so rich text outside the item is untouched.
export function completionRange(text: string, caret: number) {
  const prefixEnd = descriptionItemStart(text) ?? 0;
  const start = Math.max(caret >= prefixEnd ? prefixEnd : 0, text.slice(0, caret).lastIndexOf(",") + 1, text.slice(0, caret).lastIndexOf("\n") + 1);
  const nextComma = text.indexOf(",", caret);
  const nextLine = text.indexOf("\n", caret);
  const nextHyphenMatch = /[ \t]+-(?:[ \t]+|$)/.exec(text.slice(caret));
  const nextHyphen = nextHyphenMatch ? caret + nextHyphenMatch.index : -1;
  const end = Math.min(...[nextComma, nextLine, nextHyphen, text.length].filter((offset) => offset >= 0));
  const leading = text.slice(start, end).match(/^\s*/)?.[0].length ?? 0;
  const trailing = text.slice(start + leading, end).match(/\s*$/)?.[0].length ?? 0;
  const from = start + leading;
  return { from, to: Math.max(from, end - trailing), query: text.slice(from, Math.max(from, caret)) };
}

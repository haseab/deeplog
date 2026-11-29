export type DescriptionSection = "activity" | "item" | "context";
export type DescriptionParts = { activity: string; items: string[]; context: string };
export type DescriptionCompletion = DescriptionParts & {
  section: DescriptionSection;
  from: number;
  to: number;
  query: string;
};

export function isDescriptionSuggestion(text: string): boolean {
  const words = text.trim().split(/\s+/);
  return !!text.trim() && words.length <= 10;
}

export function descriptionSuggestions(text: string): DescriptionParts {
  const parts = parseDescription(text);
  return {
    activity: isDescriptionSuggestion(parts.activity) ? parts.activity : "",
    items: parts.items.filter(isDescriptionSuggestion),
    context: isDescriptionSuggestion(parts.context) ? parts.context : "",
  };
}

// Whitespace distinguishes section delimiters from words such as "sign-in".
export function descriptionSeparators(text: string) {
  return [...text.matchAll(/[ \t]+-(?:[ \t]+|(?=\n|$))/g)].map((match) => ({
    from: match.index!, to: match.index! + match[0].length,
  }));
}

export function parseDescription(text: string): DescriptionParts {
  const [first, second, third] = descriptionSeparators(text);
  return {
    activity: text.slice(0, first?.from ?? text.length).trim(),
    items: first ? text.slice(first.to, second?.from ?? text.length)
      .split(/[,\n]/).map((item) => item.trim()).filter(Boolean) : [],
    context: second ? text.slice(second.to, third?.from ?? text.length).trim() : "",
  };
}

export function descriptionCompletion(text: string, caret: number): DescriptionCompletion | null {
  const separators = descriptionSeparators(text);
  // Prose must not reopen suggestions at a comma or a later section delimiter.
  let sectionStart = 0;
  for (const separator of [...separators, { from: text.length, to: text.length }]) {
    const section = text.slice(sectionStart, separator.from).trim();
    if (section && !isDescriptionSuggestion(section)) return null;
    sectionStart = separator.to;
  }
  const before = separators.filter((separator) => separator.to <= caret);
  if (before.length > 2) return null;
  // No completion while the caret is inside the delimiter's whitespace.
  if (separators.some((separator) => caret > separator.from && caret < separator.to)) return null;
  const section: DescriptionSection = before.length === 0 ? "activity" : before.length === 1 ? "item" : "context";
  let from = before.at(-1)?.to ?? 0;
  let to = separators[before.length]?.from ?? text.length;
  if (section === "item") {
    from = Math.max(from, text.slice(0, caret).lastIndexOf(",") + 1, text.slice(0, caret).lastIndexOf("\n") + 1);
    const comma = text.indexOf(",", caret);
    const line = text.indexOf("\n", caret);
    to = Math.min(to, ...[comma, line].filter((offset) => offset >= 0));
  }
  from += text.slice(from, to).match(/^\s*/)?.[0].length ?? 0;
  to -= text.slice(from, to).match(/\s*$/)?.[0].length ?? 0;
  to = Math.max(from, to);
  const parts = parseDescription(text);
  // Context ranking uses the other items, not the partial item being completed.
  if (section === "item") {
    const [first, second] = separators;
    parts.items = (text.slice(first.to, from) + text.slice(to, second?.from ?? text.length))
      .split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return { ...parts, section, from, to, query: text.slice(from, Math.max(from, caret)) };
}

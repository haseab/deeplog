import { expect, it } from "vitest";
import { descriptionCompletion } from "./description-sections";

const fiftyWords = Array.from({ length: 50 }, () => "word").join(" ");
const prose = `${fiftyWords} extra`;

it("keeps short sections eligible and suppresses prose in every section", () => {
  for (const prefix of ["", "Planning - ", "Planning - Review - "]) {
    const short = `${prefix}${fiftyWords}`;
    expect(descriptionCompletion(short, short.length)).not.toBeNull();
    const long = `${prefix}${prose}`;
    expect(descriptionCompletion(long, long.length)).toBeNull();
    expect(descriptionCompletion(long, prefix.length + 3)).toBeNull();
  }
});

it("does not reopen suggestions after commas, newlines, or the second hyphen in prose", () => {
  for (const suffix of [", ", "\n", " - ", " - brief"]) {
    const text = `Planning - ${prose}${suffix}`;
    expect(descriptionCompletion(text, text.length)).toBeNull();
  }
  const text = `Planning - ${fiftyWords}, extra`;
  expect(descriptionCompletion(text, text.length)).toBeNull();
});

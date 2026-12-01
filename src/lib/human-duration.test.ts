import {expect, it} from "vitest";
import {parseHumanDuration, humanDuration} from "./human-duration";
it.each([["30",1800],["1h 15m",4500],["30s",30],["0:00:00",0],["1:30:00",5400],["1:30",5400],["0.5",30]])("parses %s", (text, seconds) => expect(parseHumanDuration(text as string)).toBe(seconds));
it.each(["", "bad", "-2", "1m junk", "2m 3h", "1h1h", "1:99:00", "Infinity"])("rejects %s", text => expect(parseHumanDuration(text)).toBeNull());
it("round trips whole seconds", () => {for(const n of [0,1,30,60,61,3600,4591,604800]) expect(parseHumanDuration(humanDuration(n))).toBe(n);});

import { expect, test } from "bun:test";
import { parseSkillDraft } from "../src/lib/canvas/skill-drafting";
import { parseSubtitleHighlightResponse } from "../src/lib/timeline/subtitle-highlight-service";
import { validateStructuredValue } from "../src/lib/structured-output";

const entry = { index: 1, startMs: 0, endMs: 1000, text: "hello world" };

test("skill draft rejects prose and incomplete fields", () => {
    expect(() => parseSkillDraft('draft {"skillName":"test"}')).toThrow();
    expect(() => parseSkillDraft('{"skillName":"test","tag":"drama","description":"description","instruction":""}')).toThrow();
    expect(parseSkillDraft('{"skillName":"test","tag":"drama","description":"description","instruction":"instruction"}').instruction).toBe("instruction");
});

test("subtitle highlight accepts genuine empty result and rejects corrupt ranges", () => {
    expect(parseSubtitleHighlightResponse({ highlights: [] }, [entry])).toEqual([]);
    expect(parseSubtitleHighlightResponse({ highlights: [{ entryIndex: 1, shouldHighlight: false, highlightText: "", start: 0, end: 0 }] }, [entry])).toEqual([]);
    const selected = { entryIndex: 1, shouldHighlight: true, highlightText: "hello", start: 0, end: 5 };
    expect(parseSubtitleHighlightResponse({ highlights: [selected] }, [entry])).toHaveLength(1);
    expect(() => parseSubtitleHighlightResponse({ highlights: [{ ...selected, start: 0.5 }] }, [entry])).toThrow();
    expect(() => parseSubtitleHighlightResponse({ highlights: [{ ...selected, highlightText: "wrong" }] }, [entry])).toThrow();
    expect(() => parseSubtitleHighlightResponse({ highlights: [selected, selected] }, [entry])).toThrow();
    expect(() => parseSubtitleHighlightResponse({ highlights: [{ ...selected, shouldHighlight: false }] }, [entry])).toThrow();
});

test("structured validation reports paths for missing and extra nested fields", () => {
    const schema = {
        type: "object", properties: {
            item: { type: "object", required: ["a/b"], additionalProperties: false, properties: { "a/b": { type: "string" } } },
        },
    };
    expect(() => validateStructuredValue({ item: {} }, schema, "test")).toThrow("字段 /item/a~1b");
    expect(() => validateStructuredValue({ item: { "a/b": "yes", "extra/key": true } }, schema, "test")).toThrow("字段 /item/extra~1key");
});

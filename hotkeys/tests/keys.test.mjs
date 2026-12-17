import { test } from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".test-build", "keys.mjs");
await esbuild.build({ entryPoints: [path.join(root, "keys.ts")], outfile: out, bundle: true, format: "esm", logLevel: "silent" });
const k = await import(out + "?t=" + Date.now());

const ev = (o) => ({ key: "", code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...o });

test("strokeFromEvent: chords", () => {
    assert.equal(k.strokeFromEvent(ev({ key: "N", code: "KeyN", ctrlKey: true, shiftKey: true })), "ctrl+shift+n");
    assert.equal(k.strokeFromEvent(ev({ key: "g", code: "KeyG", ctrlKey: true })), "ctrl+g");
    assert.equal(k.strokeFromEvent(ev({ key: "k", code: "KeyK", metaKey: true })), "meta+k");
    assert.equal(k.strokeFromEvent(ev({ key: "Enter", shiftKey: true })), "shift+enter");
    assert.equal(k.strokeFromEvent(ev({ key: "ArrowUp", ctrlKey: true })), "ctrl+arrowup");
});

test("strokeFromEvent: plain keys and case", () => {
    assert.equal(k.strokeFromEvent(ev({ key: "o", code: "KeyO" })), "o");
    assert.equal(k.strokeFromEvent(ev({ key: "M", code: "KeyM", shiftKey: true })), "M");
    assert.equal(k.strokeFromEvent(ev({ key: "C", code: "KeyC", shiftKey: true })), "C");
    // Caps Lock on, no Shift: still the lowercase stroke "o"
    assert.equal(k.strokeFromEvent(ev({ key: "O", code: "KeyO" })), "o");
    assert.equal(k.strokeFromEvent(ev({ key: " ", code: "Space" })), "space");
    assert.equal(k.strokeFromEvent(ev({ key: "?", code: "Slash", shiftKey: true })), "?");
});

test("strokeFromEvent: macOS Alt+letter produces a symbol but we recover the key", () => {
    assert.equal(k.strokeFromEvent(ev({ key: "ø", code: "KeyO", altKey: true })), "alt+o");
});

test("strokeFromEvent: modifier-only presses are ignored", () => {
    for (const key of ["Control", "Shift", "Alt", "Meta"]) assert.equal(k.strokeFromEvent(ev({ key })), null);
});

test("isPrintablePlain", () => {
    assert.equal(k.isPrintablePlain(ev({ key: "o" })), true);
    assert.equal(k.isPrintablePlain(ev({ key: "M", shiftKey: true })), true);
    assert.equal(k.isPrintablePlain(ev({ key: "o", ctrlKey: true })), false);
    assert.equal(k.isPrintablePlain(ev({ key: "Enter" })), false);
});

test("normalizeCombo", () => {
    assert.equal(k.normalizeCombo("Ctrl+Shift+N"), "ctrl+shift+n");
    assert.equal(k.normalizeCombo("shift+ctrl+n"), "ctrl+shift+n");
    assert.equal(k.normalizeCombo("alt+shift+K"), "alt+shift+k");
    assert.equal(k.normalizeCombo("o o"), "o o");
    assert.equal(k.normalizeCombo("C C"), "C C");
    assert.equal(k.normalizeCombo("shift+c shift+c"), "C C");
    assert.equal(k.normalizeCombo("M"), "M");
    assert.equal(k.normalizeCombo("Esc"), "escape");
    assert.equal(k.normalizeCombo("ctrl++"), "ctrl++");
    assert.equal(k.normalizeCombo("mod+k", true), "meta+k");
    assert.equal(k.normalizeCombo("mod+k", false), "ctrl+k");
    assert.equal(k.normalizeCombo("cmd+option+j"), "alt+meta+j");
    assert.equal(k.normalizeCombo(""), null);
    assert.equal(k.normalizeCombo("ctrl"), null);
    assert.equal(k.normalizeCombo("ctrl+shift"), null);
});

test("normalizeCombo repairs the legacy 'ctrl+t+t' form as a sequence", () => {
    assert.equal(k.normalizeCombo("ctrl+t+t"), "ctrl+t t");
});

test("normalizeKeymaps migrates, canonicalises and drops junk", () => {
    const r = k.normalizeKeymaps({ "ctrl+t+t": "daily-notes", "Ctrl+G": "graph:open", "": "x", "o o": "  " });
    assert.deepEqual(r.keymaps, { "ctrl+t t": "daily-notes", "ctrl+g": "graph:open" });
    assert.equal(r.changed, true);
    const same = k.normalizeKeymaps({ "ctrl+g": "graph:open" });
    assert.equal(same.changed, false);
});

test("every default keymap round-trips unchanged", () => {
    const defaults = {
        "ctrl+shift+n": 1, "ctrl+g": 1, "ctrl+t t": 1, "ctrl+r": 1, "ctrl+b": 1,
        "o o": 1, "o r": 1, "c c": 1, "C C": 1, M: 1,
    };
    for (const combo of Object.keys(defaults)) assert.equal(k.normalizeCombo(combo), combo);
});

test("findShadowed", () => {
    assert.deepEqual(k.findShadowed({ o: "a", "o o": "b", "x y": "c" }), [{ shadowed: "o o", by: "o" }]);
    assert.deepEqual(k.findShadowed({ "o o": "a", "o r": "b" }), []);
});

const makeMatcher = (map, timeout = 500) => {
    const m = new k.SequenceMatcher(timeout);
    m.setKeymap(map);
    return m;
};

test("matcher: single chord matches immediately", () => {
    const m = makeMatcher({ "ctrl+g": "graph:open" });
    assert.deepEqual(m.feed("ctrl+g", false, 0), { kind: "match", action: "graph:open", sequence: "ctrl+g" });
});

test("matcher: two-key sequence", () => {
    const m = makeMatcher({ "o o": "switcher:open", "o r": "random" });
    assert.deepEqual(m.feed("o", false, 0), { kind: "pending", buffer: ["o"] });
    assert.deepEqual(m.feed("o", false, 100), { kind: "match", action: "switcher:open", sequence: "o o" });
    m.feed("o", false, 1000);
    assert.equal(m.feed("r", false, 1100).action, "random");
});

test("matcher: leader chord then plain key, e.g. 'ctrl+t t'", () => {
    const m = makeMatcher({ "ctrl+t t": "daily-notes" });
    assert.equal(m.feed("ctrl+t", false, 0).kind, "pending");
    // The follow-up is a plain key pressed while typing in the editor: allowed mid-sequence.
    assert.equal(m.feed("t", true, 100).action, "daily-notes");
});

test("matcher: sequence expires after the timeout", () => {
    const m = makeMatcher({ "o o": "switcher:open" });
    assert.equal(m.feed("o", false, 0).kind, "pending");
    // Too late: this 'o' starts a NEW sequence rather than completing the old one.
    assert.equal(m.feed("o", false, 600).kind, "pending");
    assert.equal(m.feed("o", false, 700).kind, "match");
});

test("matcher: plain keys while typing never start a sequence (typing is not swallowed)", () => {
    const m = makeMatcher({ "o o": "switcher:open", M: "record-audio", "ctrl+g": "graph:open" });
    assert.equal(m.feed("o", true, 0).kind, "none");
    assert.equal(m.feed("o", true, 50).kind, "none");
    assert.equal(m.feed("M", true, 100).kind, "none");
    // ...but chords with modifiers still work while typing.
    assert.equal(m.feed("ctrl+g", false, 150).kind, "match");
    // ...and the same plain keys work when NOT typing.
    assert.equal(m.feed("M", false, 200).kind, "match");
});

test("matcher: wrong second key abandons the sequence, and is re-tried as a fresh start", () => {
    const m = makeMatcher({ "o o": "switcher:open", "c c": "canvas" });
    assert.equal(m.feed("o", false, 0).kind, "pending");
    assert.equal(m.feed("c", false, 50).kind, "pending"); // 'c' starts "c c"
    assert.equal(m.feed("c", false, 100).action, "canvas");
});

test("matcher: unrelated key resets and is not consumed", () => {
    const m = makeMatcher({ "o o": "switcher:open" });
    assert.equal(m.feed("o", false, 0).kind, "pending");
    assert.equal(m.feed("x", false, 50).kind, "none");
    assert.deepEqual(m.pending, []);
});

test("matcher: exact match wins over longer sequences sharing its prefix", () => {
    const m = makeMatcher({ o: "short", "o o": "long" });
    assert.equal(m.feed("o", false, 0).action, "short");
});

test("matcher: empty actions are ignored", () => {
    const m = makeMatcher({ "o o": "" });
    assert.equal(m.feed("o", false, 0).kind, "none");
});

test("matcher: uppercase sequence 'C C' is distinct from 'c c'", () => {
    const m = makeMatcher({ "c c": "open", "C C": "force" });
    assert.equal(m.feed("C", false, 0).kind, "pending");
    assert.equal(m.feed("C", false, 10).action, "force");
    assert.equal(m.feed("c", false, 500).kind, "pending");
    assert.equal(m.feed("c", false, 510).action, "open");
});

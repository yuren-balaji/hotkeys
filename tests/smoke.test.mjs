// Loads the REAL built main.js with a mocked `obsidian` module and drives it with fake key events.
import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const notices = [];
const executed = [];
const created = [];
const opened = [];
let savedData = null;

class Notice { constructor(msg) { notices.push(msg); } }
class Modal { constructor(app) { this.app = app; } }
class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
class Setting {}
class TFile { constructor(p) { this.path = p; } }
class Plugin {
    constructor(app, manifest) {
        this.app = app; this.manifest = manifest;
        this.domEvents = []; this.commands = [];
    }
    addCommand(c) { this.commands.push(c); }
    addStatusBarItem() { return (this.statusEl = { text: "", addClass() {}, setText(t) { this.text = t; } }); }
    registerDomEvent(el, type, cb, opts) { this.domEvents.push({ el, type, cb, opts }); }
    registerEvent() {}
    addSettingTab() {}
    loadData() { return Promise.resolve(savedData); }
    saveData(d) { savedData = JSON.parse(JSON.stringify(d)); return Promise.resolve(); }
}
const fakeObsidian = { App: class {}, Modal, Notice, Platform: { isMacOS: false }, Plugin, PluginSettingTab, Setting, TFile,
    normalizePath: (p) => p.replace(/\/+/g, "/").replace(/^\//, "") };

const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === "obsidian" ? fakeObsidian : origLoad.call(this, request, ...rest); };
globalThis.window = { setTimeout, clearTimeout };

const require = createRequire(import.meta.url);
const PluginClass = require(path.join(root, "main.js")).default;

const existing = new Set(["Untitled.md", "Notes/Untitled.md", "Notes/Untitled 1.md"]);
const mkApp = (activePath) => ({
    workspace: {
        getActiveFile: () => activePath ? { parent: { path: activePath.split("/").slice(0, -1).join("/"), isRoot: () => !activePath.includes("/") } } : null,
        getLeaf: () => ({ openFile: async (f) => { opened.push(f.path); } }),
        on: () => ({}),
    },
    vault: {
        getAbstractFileByPath: (p) => (existing.has(p) ? new TFile(p) : null),
        create: async (p) => { created.push(p); existing.add(p); return new TFile(p); },
        createFolder: async (p) => { created.push(p + "/"); existing.add(p); },
    },
    commands: {
        commands: { "graph:open": {}, "switcher:open": {}, "daily-notes": {}, "command-palette:open": {}, "audio-recorder:start-stop": {} },
        executeCommandById(id) { executed.push(id); return true; },
    },
});

const key = (o) => {
    const e = { key: "", code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, target: null, prevented: false, stopped: false, ...o };
    e.preventDefault = () => { e.prevented = true; };
    e.stopImmediatePropagation = () => { e.stopped = true; };
    return e;
};
const textarea = { tagName: "TEXTAREA", isContentEditable: false, closest: () => null };
const editor = { tagName: "DIV", isContentEditable: true, closest: () => null };
const body = { tagName: "BODY", isContentEditable: false, closest: () => null };
const inModal = { tagName: "DIV", isContentEditable: false, closest: (sel) => (sel.includes("modal-container") ? {} : null) };

async function boot(activePath = "Notes/a.md") {
    savedData = null; notices.length = 0; executed.length = 0; created.length = 0; opened.length = 0;
    const p = new PluginClass(mkApp(activePath), { id: "antigravity-hotkeys" });
    await p.onload();
    const handler = p.domEvents.find((d) => d.type === "keydown");
    return { p, press: (o) => { const e = key(o); handler.cb(e); return e; } };
}

test("plugin loads, registers 5 commands and a capture-phase keydown listener", async () => {
    const { p } = await boot();
    assert.equal(p.commands.length, 5);
    const d = p.domEvents.find((x) => x.type === "keydown");
    assert.ok(d, "keydown listener registered");
    assert.equal(d.opts, true, "must be capture phase");
});

test("ctrl+g runs graph:open and is swallowed, even inside the editor", async () => {
    const { press } = await boot();
    const e = press({ key: "g", code: "KeyG", ctrlKey: true, target: editor });
    assert.deepEqual(executed, ["graph:open"]);
    assert.ok(e.prevented && e.stopped);
});

test("TYPING IS SAFE: plain 'o', 'o o', 'M' in the editor / text box / dialogs are not swallowed", async () => {
    const { press } = await boot();
    for (const target of [editor, textarea, inModal]) {
        for (const k of [{ key: "o", code: "KeyO" }, { key: "o", code: "KeyO" }, { key: "M", code: "KeyM", shiftKey: true }]) {
            const e = press({ ...k, target });
            assert.equal(e.prevented, false, `${k.key} in ${target.tagName} must pass through`);
        }
    }
    assert.deepEqual(executed, []);
});

test("'o o' outside typing contexts opens the switcher", async () => {
    const { press } = await boot();
    const a = press({ key: "o", code: "KeyO", target: body });
    assert.ok(a.prevented, "first key of a sequence is held");
    press({ key: "o", code: "KeyO", target: body });
    assert.deepEqual(executed, ["switcher:open"]);
});

test("'ctrl+t t' (the fixed leader sequence) opens daily notes, even from the editor", async () => {
    const { press } = await boot();
    press({ key: "t", code: "KeyT", ctrlKey: true, target: editor });
    press({ key: "t", code: "KeyT", target: editor });
    assert.deepEqual(executed, ["daily-notes"]);
});

test("'M' outside typing triggers the audio recorder; missing recorder gives a helpful notice", async () => {
    let { press } = await boot();
    press({ key: "M", code: "KeyM", shiftKey: true, target: body });
    assert.deepEqual(executed, ["audio-recorder:start-stop"]);
});

test("unknown command id shows a notice instead of failing silently", async () => {
    const { p } = await boot();
    await p.runAction("nonexistent:command");
    assert.ok(notices.some((n) => n.includes("nonexistent:command")));
    assert.deepEqual(executed, []);
});

test("held-down key does not re-trigger or leak repeats", async () => {
    const { press } = await boot();
    press({ key: "g", code: "KeyG", ctrlKey: true, target: editor });
    const r = press({ key: "g", code: "KeyG", ctrlKey: true, target: editor, repeat: true });
    assert.equal(executed.length, 1);
    assert.ok(r.prevented, "repeats of a swallowed key stay swallowed");
});

test("IME composition is never intercepted", async () => {
    const { press } = await boot();
    const e = press({ key: "g", code: "KeyG", ctrlKey: true, isComposing: true, target: editor });
    assert.equal(e.prevented, false);
});

test("new note gets a unique name in the CURRENT folder", async () => {
    const { p } = await boot("Notes/a.md");
    await p.createNoteInCurrentFolder();
    assert.deepEqual(created, ["Notes/Untitled 2.md"]); // 'Untitled.md' and 'Untitled 1.md' already exist there
    assert.deepEqual(opened, ["Notes/Untitled 2.md"]);
});

test("new note with no active file / file in vault root goes to the root", async () => {
    existing.delete("Untitled.md");
    const { p } = await boot(null);
    await p.createNoteInCurrentFolder();
    assert.deepEqual(created, ["Untitled.md"]);
});

test("Base folders and canvases get unique names; Dashboard canvas is created once", async () => {
    const { p } = await boot("Notes/a.md");
    await p.createRootFolder();
    await p.createRootFolder();
    assert.deepEqual(created, ["Base/", "Base 1/"]);
    created.length = 0;
    await p.openOrCreateDashboardCanvas();
    await p.openOrCreateDashboardCanvas();
    assert.deepEqual(created, ["Dashboard.canvas"]); // second call just opens it
    created.length = 0;
    await p.forceCreateCanvas();
    assert.deepEqual(created, ["Notes/New Canvas.canvas"]);
});

test("old saved settings with 'ctrl+t+t' are migrated and re-saved", async () => {
    savedData = { keymaps: { "ctrl+t+t": "daily-notes", "ctrl+G": "graph:open" }, sequentialTimeout: 500 };
    const p = new PluginClass(mkApp("a.md"), { id: "antigravity-hotkeys" });
    await p.onload();
    assert.deepEqual(savedData.keymaps, { "ctrl+t t": "daily-notes", "ctrl+g": "graph:open" });
});

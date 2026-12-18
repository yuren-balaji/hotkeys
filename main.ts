import {
    App,
    Modal,
    Notice,
    Platform,
    Plugin,
    PluginSettingTab,
    Setting,
    TFile,
    normalizePath,
} from 'obsidian';
import {
    SequenceMatcher,
    findShadowed,
    isPrintablePlain,
    normalizeCombo,
    normalizeKeymaps,
    strokeFromEvent,
} from './keys';

interface HotkeysSettings {
    keymaps: Record<string, string>;
    sequentialTimeout: number;
    allowPlainKeysWhileTyping: boolean;
}

const DEFAULT_KEYMAPS: Record<string, string> = {
    'ctrl+shift+n': 'create-note-in-folder',
    'ctrl+g': 'graph:open',
    'ctrl+t t': 'daily-notes',
    'ctrl+r': 'command-palette:open',
    'ctrl+b': 'create-root-folder',
    'o o': 'switcher:open',
    'o r': 'zk-prefixer:open-random-note',
    'c c': 'open-dashboard-canvas',
    'C C': 'force-create-canvas',
    'M': 'record-audio',
};

const DEFAULT_SETTINGS: HotkeysSettings = {
    keymaps: DEFAULT_KEYMAPS,
    sequentialTimeout: 500,
    allowPlainKeysWhileTyping: false,
};

/** Obsidian's command manager is not in the public typings. */
interface CommandManagerLike {
    commands: Record<string, { id: string; name: string }>;
    executeCommandById(id: string): boolean;
}

const DATALIST_ID = 'hotkeys-command-ids';
const CANVAS_EMPTY = '{"nodes":[],"edges":[]}';

/** True when the key event came from somewhere the user is typing text. */
function isTypingContext(target: EventTarget | null): boolean {
    // Not `instanceof Element`: events from pop-out windows come from another realm.
    const el = target as Element | null;
    if (!el || typeof el.closest !== 'function') return false;

    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if ((el as HTMLElement).isContentEditable) return true;
    // Don't fire plain-key shortcuts behind open dialogs / the quick switcher / the palette.
    return el.closest('.modal-container, .prompt, .suggestion-container') !== null;
}

/* -------------------------------------------------------------------------- */
/*  Add-keymap dialog (with a key recorder)                                   */
/* -------------------------------------------------------------------------- */

class AddKeymapModal extends Modal {
    private combo = '';
    private action = '';
    private comboInput!: HTMLInputElement;
    private recordButtonEl!: HTMLButtonElement;
    private recordTimer: number | null = null;
    private recorded: string[] = [];

    constructor(
        app: App,
        private plugin: HotkeysPlugin,
        private onSubmit: (combo: string, action: string) => void | Promise<void>,
    ) {
        super(app);
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl('h2', { text: 'Add custom keymap' });

        new Setting(contentEl)
            .setName('Key combo')
            .setDesc('Type it (e.g. "ctrl+k" or "o o") or press Record and then press the keys.')
            .addText((text) => {
                this.comboInput = text.inputEl;
                text.setPlaceholder('ctrl+k').onChange((v) => (this.combo = v));
            })
            .addButton((btn) => {
                this.recordButtonEl = btn.buttonEl;
                btn.setButtonText('Record').onClick(() => this.toggleRecording());
            });

        new Setting(contentEl)
            .setName('Command ID')
            .setDesc('The Obsidian command to run. Start typing to see suggestions.')
            .addText((text) => {
                this.plugin.attachCommandSuggestions(text.inputEl);
                text.setPlaceholder('editor:toggle-bold').onChange((v) => (this.action = v));
            });

        new Setting(contentEl).addButton((btn) =>
            btn
                .setButtonText('Add')
                .setCta()
                .onClick(() => this.submit()),
        );
    }

    private toggleRecording() {
        if (this.plugin.captureHandler) {
            this.stopRecording(false);
        } else {
            this.startRecording();
        }
    }

    private startRecording() {
        this.recorded = [];
        this.recordButtonEl.setText('Press keys…');
        this.plugin.captureHandler = (stroke: string) => {
            if (stroke === 'escape') {
                this.stopRecording(false);
                return;
            }
            this.recorded.push(stroke);
            this.recordButtonEl.setText(this.recorded.join(' ') + ' …');
            if (this.recordTimer !== null) window.clearTimeout(this.recordTimer);
            // Finish once the user pauses.
            this.recordTimer = window.setTimeout(() => this.stopRecording(true), 1200);
        };
    }

    private stopRecording(apply: boolean) {
        this.plugin.captureHandler = null;
        if (this.recordTimer !== null) {
            window.clearTimeout(this.recordTimer);
            this.recordTimer = null;
        }
        if (apply && this.recorded.length > 0) {
            this.combo = this.recorded.join(' ');
            this.comboInput.value = this.combo;
        }
        this.recorded = [];
        this.recordButtonEl.setText('Record');
    }

    private submit() {
        const combo = normalizeCombo(this.combo, Platform.isMacOS);
        const action = this.action.trim();
        if (!combo) {
            new Notice('That key combo could not be understood. Try something like "ctrl+k" or "o o".');
            return;
        }
        if (!action) {
            new Notice('Please enter a command ID.');
            return;
        }
        void this.onSubmit(combo, action);
        this.close();
    }

    onClose() {
        this.stopRecording(false);
        this.contentEl.empty();
    }
}

/* -------------------------------------------------------------------------- */
/*  Plugin                                                                    */
/* -------------------------------------------------------------------------- */

export default class HotkeysPlugin extends Plugin {
    settings!: HotkeysSettings;

    /** When set, the next key strokes are delivered here instead of triggering shortcuts. */
    captureHandler: ((stroke: string) => void) | null = null;

    private matcher = new SequenceMatcher(DEFAULT_SETTINGS.sequentialTimeout);
    private statusEl: HTMLElement | null = null;
    private pendingTimer: number | null = null;
    private lastKeyConsumed = false;

    /** Actions implemented by this plugin itself (also registered as real commands). */
    private readonly builtinActions: Record<string, { name: string; run: () => Promise<void> }> = {
        'create-note-in-folder': {
            name: 'Create note in current folder',
            run: () => this.createNoteInCurrentFolder(),
        },
        'create-root-folder': {
            name: 'Create new Base (folder) in root',
            run: () => this.createRootFolder(),
        },
        'open-dashboard-canvas': {
            name: 'Open or create Dashboard canvas',
            run: () => this.openOrCreateDashboardCanvas(),
        },
        'force-create-canvas': {
            name: 'Create canvas in current folder',
            run: () => this.forceCreateCanvas(),
        },
        'record-audio': {
            name: 'Start/stop audio recording',
            run: () => this.toggleAudioRecording(),
        },
    };

    async onload() {
        await this.loadSettings();

        for (const [id, action] of Object.entries(this.builtinActions)) {
            this.addCommand({
                id,
                name: action.name,
                callback: () => this.safely(action.run),
            });
        }

        this.statusEl = this.addStatusBarItem();
        this.statusEl.addClass('hotkeys-pending');

        // Capture phase on the window so we see keys before Obsidian's own hotkeys do.
        this.registerDomEvent(window, 'keydown', this.onKeyDown, true);
        // Pop-out windows are separate `window` objects.
        this.registerEvent(
            this.app.workspace.on('window-open', (_win, popoutWindow) => {
                this.registerDomEvent(popoutWindow, 'keydown', this.onKeyDown, true);
            }),
        );

        this.addSettingTab(new HotkeysSettingTab(this.app, this));
    }

    onunload() {
        this.captureHandler = null;
        this.clearPending();
        activeDocument.getElementById(DATALIST_ID)?.remove();
    }

    /* ----------------------------- key handling ---------------------------- */

    private onKeyDown = (evt: KeyboardEvent): void => {
        if (evt.isComposing) return; // IME in progress

        const stroke = strokeFromEvent(evt);
        if (!stroke) return; // modifier key on its own

        // Key recorder in the "Add keymap" dialog.
        if (this.captureHandler) {
            evt.preventDefault();
            evt.stopImmediatePropagation();
            if (!evt.repeat) this.captureHandler(stroke);
            return;
        }

        // Holding a key down: keep swallowing it if we swallowed the first press,
        // so e.g. holding Ctrl+B doesn't leak repeats through to the editor.
        if (evt.repeat) {
            if (this.lastKeyConsumed) {
                evt.preventDefault();
                evt.stopImmediatePropagation();
            }
            return;
        }

        const plainBlocked =
            !this.settings.allowPlainKeysWhileTyping && isPrintablePlain(evt) && isTypingContext(evt.target);

        const result = this.matcher.feed(stroke, plainBlocked, Date.now());
        this.lastKeyConsumed = result.kind !== 'none';

        if (result.kind === 'none') {
            this.clearPending();
            return;
        }

        evt.preventDefault();
        evt.stopImmediatePropagation();

        if (result.kind === 'pending') {
            this.showPending(result.buffer);
        } else {
            this.clearPending();
            void this.safely(() => this.runAction(result.action));
        }
    };

    private showPending(buffer: string[]) {
        this.statusEl?.setText(buffer.join(' ') + ' …');
        if (this.pendingTimer !== null) window.clearTimeout(this.pendingTimer);
        this.pendingTimer = window.setTimeout(() => this.clearPending(), this.settings.sequentialTimeout);
    }

    private clearPending() {
        if (this.pendingTimer !== null) {
            window.clearTimeout(this.pendingTimer);
            this.pendingTimer = null;
        }
        this.matcher.reset();
        this.statusEl?.setText('');
    }

    /* -------------------------------- actions ------------------------------ */

    private get commandManager(): CommandManagerLike {
        return (this.app as unknown as { commands: CommandManagerLike }).commands;
    }

    private async safely(fn: () => Promise<void>): Promise<void> {
        try {
            await fn();
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error('[Hotkeys]', e);
            new Notice(`Hotkeys: ${msg}`);
        }
    }

    async runAction(rawId: string): Promise<void> {
        const id = rawId.trim();
        const prefix = `${this.manifest.id}:`;
        const ownId = id.startsWith(prefix) ? id.slice(prefix.length) : id;

        const builtin = this.builtinActions[ownId];
        if (builtin) {
            await builtin.run();
            return;
        }

        const cmds = this.commandManager;
        if (!cmds.commands[id]) {
            new Notice(`Hotkeys: no command with ID "${id}". Is that plugin enabled?`);
            return;
        }
        cmds.executeCommandById(id);
    }

    private async toggleAudioRecording(): Promise<void> {
        const cmds = this.commandManager;
        const candidates = ['audio-recorder:start-stop', 'obsidian-audio-recorder:start-stop'];
        const found = candidates.find((c) => cmds.commands[c]);
        if (!found) {
            new Notice('No audio recorder command found. Enable the core "Audio recorder" plugin.');
            return;
        }
        cmds.executeCommandById(found);
    }

    private currentFolderPath(): string {
        const parent = this.app.workspace.getActiveFile()?.parent;
        return parent && !parent.isRoot() ? parent.path : '';
    }

    /** First path of the form "<folder>/<base>[ n]<ext>" that doesn't exist yet. */
    private uniquePath(folder: string, base: string, ext: string): string {
        for (let n = 0; ; n++) {
            const name = n === 0 ? `${base}${ext}` : `${base} ${n}${ext}`;
            const path = normalizePath(folder ? `${folder}/${name}` : name);
            if (!this.app.vault.getAbstractFileByPath(path)) return path;
        }
    }

    async createNoteInCurrentFolder(): Promise<void> {
        const path = this.uniquePath(this.currentFolderPath(), 'Untitled', '.md');
        const file = await this.app.vault.create(path, '');
        await this.app.workspace.getLeaf('tab').openFile(file);
    }

    async createRootFolder(): Promise<void> {
        const path = this.uniquePath('', 'Base', '');
        await this.app.vault.createFolder(path);
        new Notice(`Created folder: ${path}`);
    }

    async openOrCreateDashboardCanvas(): Promise<void> {
        const path = 'Dashboard.canvas';
        const existing = this.app.vault.getAbstractFileByPath(path);
        if (existing instanceof TFile) {
            await this.app.workspace.getLeaf(false).openFile(existing);
        } else if (existing) {
            new Notice(`"${path}" exists but is a folder.`);
        } else {
            const file = await this.app.vault.create(path, CANVAS_EMPTY);
            await this.app.workspace.getLeaf(false).openFile(file);
        }
    }

    async forceCreateCanvas(): Promise<void> {
        const path = this.uniquePath(this.currentFolderPath(), 'New Canvas', '.canvas');
        const file = await this.app.vault.create(path, CANVAS_EMPTY);
        await this.app.workspace.getLeaf('tab').openFile(file);
    }

    /* ------------------------------- settings ------------------------------ */

    async loadSettings() {
        const saved = (await this.loadData()) as Partial<HotkeysSettings> | null;
        const merged: HotkeysSettings = {
            keymaps: { ...DEFAULT_KEYMAPS },
            sequentialTimeout: DEFAULT_SETTINGS.sequentialTimeout,
            allowPlainKeysWhileTyping: DEFAULT_SETTINGS.allowPlainKeysWhileTyping,
        };

        if (saved) {
            if (saved.keymaps && typeof saved.keymaps === 'object') merged.keymaps = { ...saved.keymaps };
            if (typeof saved.sequentialTimeout === 'number' && saved.sequentialTimeout >= 100) {
                merged.sequentialTimeout = saved.sequentialTimeout;
            }
            if (typeof saved.allowPlainKeysWhileTyping === 'boolean') {
                merged.allowPlainKeysWhileTyping = saved.allowPlainKeysWhileTyping;
            }
        }

        // Canonicalise saved combos (this also repairs the old "ctrl+t+t" form).
        const norm = normalizeKeymaps(merged.keymaps, Platform.isMacOS);
        merged.keymaps = norm.keymaps;
        this.settings = merged;
        this.applySettings();
        if (norm.changed) await this.saveData(this.settings);
    }

    private applySettings() {
        this.matcher.setTimeoutMs(this.settings.sequentialTimeout);
        this.matcher.setKeymap(this.settings.keymaps);
    }

    async saveSettings() {
        this.applySettings();
        await this.saveData(this.settings);
    }

    async resetKeymaps() {
        this.settings.keymaps = { ...DEFAULT_KEYMAPS };
        await this.saveSettings();
    }

    /** Give a text input autocomplete suggestions for every known command ID. */
    attachCommandSuggestions(input: HTMLInputElement) {
        const doc = input.ownerDocument;
        let list = doc.getElementById(DATALIST_ID);
        if (list) list.remove(); // rebuild so newly enabled plugins' commands appear
        list = doc.body.createEl('datalist', { attr: { id: DATALIST_ID } });

        for (const cmd of Object.values(this.commandManager.commands)) {
            list.createEl('option', { value: cmd.id, text: cmd.name });
        }
        for (const [id, action] of Object.entries(this.builtinActions)) {
            list.createEl('option', { value: id, text: action.name });
        }
        input.setAttribute('list', DATALIST_ID);
    }
}

/* -------------------------------------------------------------------------- */
/*  Settings tab                                                              */
/* -------------------------------------------------------------------------- */

class HotkeysSettingTab extends PluginSettingTab {
    private confirmReset = false;

    constructor(app: App, private plugin: HotkeysPlugin) {
        super(app, plugin);
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        new Setting(containerEl).setName('Behavior').setHeading();

        new Setting(containerEl)
            .setName('Sequence timeout (ms)')
            .setDesc('How long to wait for the next key in a sequence such as "o o".')
            .addText((text) =>
                text
                    .setValue(String(this.plugin.settings.sequentialTimeout))
                    .onChange(async (value) => {
                        const n = parseInt(value, 10);
                        if (!Number.isFinite(n) || n < 100) return; // ignore until it's a sensible number
                        this.plugin.settings.sequentialTimeout = n;
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName('Allow single-key shortcuts while typing')
            .setDesc(
                'Off (recommended): shortcuts like "o o" or "M" only work when you are NOT typing in a note ' +
                    'or text box, so normal typing is never interrupted. Shortcuts with Ctrl/Alt/Cmd always work.',
            )
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.allowPlainKeysWhileTyping).onChange(async (value) => {
                    this.plugin.settings.allowPlainKeysWhileTyping = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl).setName('Keymaps').setHeading();
        containerEl.createEl('p', {
            cls: 'setting-item-description',
            text:
                'A combo is modifiers joined with "+" (ctrl+shift+n). Separate keys with spaces for a sequence ' +
                '(o o, or ctrl+t t). Each command ID can be any Obsidian command.',
        });

        for (const [combo, action] of Object.entries(this.plugin.settings.keymaps)) {
            new Setting(containerEl)
                .setName(combo)
                .addText((text) => {
                    this.plugin.attachCommandSuggestions(text.inputEl);
                    text.setValue(action).onChange(async (value) => {
                        this.plugin.settings.keymaps[combo] = value.trim();
                        await this.plugin.saveSettings();
                    });
                })
                .addButton((btn) =>
                    btn.setButtonText('Remove').onClick(async () => {
                        delete this.plugin.settings.keymaps[combo];
                        await this.plugin.saveSettings();
                        this.display();
                    }),
                );
        }

        new Setting(containerEl)
            .setName('Add custom keymap')
            .setDesc('Map a new key combo to a command.')
            .addButton((btn) =>
                btn.setButtonText('Add').onClick(() => {
                    new AddKeymapModal(this.app, this.plugin, async (combo, action) => {
                        const keymaps = this.plugin.settings.keymaps;
                        const replaced = keymaps[combo] !== undefined;
                        keymaps[combo] = action;
                        await this.plugin.saveSettings();

                        for (const { shadowed, by } of findShadowed(keymaps)) {
                            if (shadowed === combo || by === combo) {
                                new Notice(`"${shadowed}" will never fire because "${by}" is also mapped.`, 8000);
                            }
                        }
                        if (replaced) new Notice(`Replaced the existing mapping for "${combo}".`);
                        this.display();
                    }).open();
                }),
            );

        const resetSetting = new Setting(containerEl)
            .setName('Reset keymaps')
            .setDesc('Restore the default keymaps. This removes any you added.')
            .addButton((btn) =>
                btn
                    .setButtonText(this.confirmReset ? 'Click again to confirm' : 'Reset')
                                        .onClick(async () => {
                        if (!this.confirmReset) {
                            this.confirmReset = true;
                            this.display();
                            return;
                        }
                        this.confirmReset = false;
                        await this.plugin.resetKeymaps();
                        this.display();
                    }),
            );
        resetSetting.controlEl.querySelector('button')?.addClass('mod-warning');
    }

    hide(): void {
        this.confirmReset = false;
    }
}

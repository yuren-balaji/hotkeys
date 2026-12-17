/**
 * Pure key-handling logic. No Obsidian or DOM imports, so it can be unit-tested in Node.
 *
 * Combo format
 *   - A chord is modifiers + key joined with "+":   ctrl+shift+n,  alt+k,  meta+g
 *   - A sequence is strokes separated by spaces:     o o,   ctrl+t t
 *   - Canonical modifier order: ctrl, alt, meta, shift.
 *   - Plain letters keep their case ("C C" means Shift+C twice, "c c" means c twice).
 */

export interface KeyEventLike {
    key: string;
    code: string;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
}

const MODIFIER_ONLY_KEYS = new Set([
    'Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock',
    'ScrollLock', 'Fn', 'FnLock', 'OS', 'Hyper', 'Super', 'Dead', 'Unidentified',
]);

const KEY_ALIASES: Record<string, string> = {
    ' ': 'space',
    spacebar: 'space',
    esc: 'escape',
    return: 'enter',
    del: 'delete',
    ins: 'insert',
    up: 'arrowup',
    down: 'arrowdown',
    left: 'arrowleft',
    right: 'arrowright',
    plus: '+',
};

interface Mods {
    ctrl: boolean;
    alt: boolean;
    meta: boolean;
    shift: boolean;
}

function isLetter(ch: string): boolean {
    return ch.toLowerCase() !== ch.toUpperCase();
}

/** True for a key press that would type a character (no ctrl/alt/meta held). */
export function isPrintablePlain(e: KeyEventLike): boolean {
    return !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1;
}

/** Turn a keyboard event into a canonical stroke string, or null for modifier-only presses. */
export function strokeFromEvent(e: KeyEventLike): string | null {
    if (MODIFIER_ONLY_KEYS.has(e.key)) return null;

    const hasCmd = e.ctrlKey || e.altKey || e.metaKey;
    let key = e.key;

    if (key === ' ') {
        key = 'space';
    } else if (key.length === 1) {
        // On macOS, Alt+letter types a symbol (Alt+O gives "ø"); recover the physical key.
        if (e.altKey && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase();
        else if (e.altKey && /^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);

        if (isLetter(key)) {
            // Case follows Shift, not Caps Lock. With ctrl/alt/meta, always lower-case.
            key = hasCmd ? key.toLowerCase() : e.shiftKey ? key.toUpperCase() : key.toLowerCase();
        }
    } else {
        key = key.toLowerCase();
    }

    const parts: string[] = [];
    if (e.ctrlKey) parts.push('ctrl');
    if (e.altKey) parts.push('alt');
    if (e.metaKey) parts.push('meta');
    // Shift is part of the character for plain printable keys ("C", "?"), so only
    // spell it out for named keys (shift+enter) and for chords (ctrl+shift+n).
    if (e.shiftKey && (key.length > 1 || hasCmd)) parts.push('shift');
    parts.push(key);
    return parts.join('+');
}

function buildStroke(mods: Mods, rawKey: string): string {
    const m = { ...mods };
    const hasCmd = m.ctrl || m.alt || m.meta;
    let key = KEY_ALIASES[rawKey.toLowerCase()] ?? rawKey;

    if (key.length === 1) {
        if (isLetter(key)) {
            if (hasCmd) {
                key = key.toLowerCase();
            } else if (m.shift) {
                key = key.toUpperCase();
                m.shift = false;
            }
        } else if (!hasCmd) {
            m.shift = false; // shift is baked into symbols like "?"
        }
    } else {
        key = key.toLowerCase();
    }

    const parts: string[] = [];
    if (m.ctrl) parts.push('ctrl');
    if (m.alt) parts.push('alt');
    if (m.meta) parts.push('meta');
    if (m.shift) parts.push('shift');
    parts.push(key);
    return parts.join('+');
}

function modifierFor(token: string, isMac: boolean): keyof Mods | null {
    switch (token.toLowerCase()) {
        case 'ctrl': case 'control': return 'ctrl';
        case 'alt': case 'option': case 'opt': return 'alt';
        case 'meta': case 'cmd': case 'command': case 'win': case 'super': return 'meta';
        case 'shift': return 'shift';
        case 'mod': return isMac ? 'meta' : 'ctrl';
        default: return null;
    }
}

function splitTokens(chunk: string): string[] {
    if (chunk === '+') return ['+'];
    if (chunk.endsWith('++')) return [...chunk.slice(0, -2).split('+'), '+'];
    return chunk.split('+');
}

/**
 * Normalise a user-typed combo into canonical form. Returns null if it cannot be parsed.
 *
 * Also repairs the legacy "ctrl+t+t" style by reading it as the sequence "ctrl+t t".
 */
export function normalizeCombo(input: string, isMac = false): string | null {
    const chunks = input.trim().split(/\s+/).filter(Boolean);
    if (chunks.length === 0) return null;

    const out: string[] = [];
    for (const chunk of chunks) {
        const mods: Mods = { ctrl: false, alt: false, meta: false, shift: false };
        const keys: string[] = [];
        for (const raw of splitTokens(chunk)) {
            const tok = raw.trim();
            if (!tok) continue;
            const mod = modifierFor(tok, isMac);
            if (mod) mods[mod] = true;
            else keys.push(tok);
        }
        if (keys.length === 0) return null;

        out.push(buildStroke(mods, keys[0]));
        for (let i = 1; i < keys.length; i++) {
            out.push(buildStroke({ ctrl: false, alt: false, meta: false, shift: false }, keys[i]));
        }
    }
    return out.join(' ');
}

/** Normalise every combo in a keymap, dropping unparseable ones and empty actions. */
export function normalizeKeymaps(
    keymaps: Record<string, string>,
    isMac = false,
): { keymaps: Record<string, string>; changed: boolean; dropped: string[] } {
    const result: Record<string, string> = {};
    const dropped: string[] = [];
    let changed = false;

    for (const [combo, action] of Object.entries(keymaps)) {
        const norm = normalizeCombo(combo, isMac);
        if (norm === null || typeof action !== 'string' || action.trim() === '') {
            dropped.push(combo);
            changed = true;
            continue;
        }
        if (norm !== combo) changed = true;
        result[norm] = action.trim();
    }
    return { keymaps: result, changed, dropped };
}

/**
 * Combos that can never fire because a shorter combo that is also mapped is a prefix of them.
 * e.g. mapping both "o" and "o o" makes "o o" unreachable.
 */
export function findShadowed(keymaps: Record<string, string>): Array<{ shadowed: string; by: string }> {
    const combos = Object.keys(keymaps);
    const out: Array<{ shadowed: string; by: string }> = [];
    for (const c of combos) {
        const parts = c.split(' ');
        for (let i = 1; i < parts.length; i++) {
            const prefix = parts.slice(0, i).join(' ');
            if (keymaps[prefix] !== undefined) {
                out.push({ shadowed: c, by: prefix });
                break;
            }
        }
    }
    return out;
}

export type MatchResult =
    | { kind: 'match'; action: string; sequence: string }
    | { kind: 'pending'; buffer: string[] }
    | { kind: 'none' };

const NONE: MatchResult = { kind: 'none' };

/** Tracks a partially entered key sequence and resolves it against a keymap. */
export class SequenceMatcher {
    private exact = new Map<string, string>();
    private prefixes = new Set<string>();
    private buffer: string[] = [];
    private lastTime = 0;

    constructor(private timeoutMs: number) {}

    setTimeoutMs(ms: number): void {
        this.timeoutMs = ms;
    }

    setKeymap(keymaps: Record<string, string>): void {
        this.exact.clear();
        this.prefixes.clear();
        for (const [combo, action] of Object.entries(keymaps)) {
            if (!action) continue;
            this.exact.set(combo, action);
            const parts = combo.split(' ');
            for (let i = 1; i < parts.length; i++) {
                this.prefixes.add(parts.slice(0, i).join(' '));
            }
        }
        this.buffer = [];
    }

    get pending(): string[] {
        return [...this.buffer];
    }

    reset(): void {
        this.buffer = [];
    }

    /**
     * Feed one stroke.
     * @param plainBlocked true when this is a printable plain key pressed while typing in a text
     *        field. Such a key may not START a sequence (so ordinary typing is never swallowed),
     *        but is accepted mid-sequence.
     */
    feed(stroke: string, plainBlocked: boolean, now: number): MatchResult {
        if (this.buffer.length > 0 && now - this.lastTime > this.timeoutMs) {
            this.buffer = [];
        }
        const hadBuffer = this.buffer.length > 0;
        let result = this.step(stroke, plainBlocked, now);
        // A wrong key mid-sequence abandons it; give that key a chance to start a fresh one.
        if (result.kind === 'none' && hadBuffer) {
            result = this.step(stroke, plainBlocked, now);
        }
        return result;
    }

    private step(stroke: string, plainBlocked: boolean, now: number): MatchResult {
        if (this.buffer.length === 0 && plainBlocked) return NONE;

        const seq = [...this.buffer, stroke].join(' ');
        const action = this.exact.get(seq);
        if (action !== undefined) {
            this.buffer = [];
            return { kind: 'match', action, sequence: seq };
        }
        if (this.prefixes.has(seq)) {
            this.buffer = [...this.buffer, stroke];
            this.lastTime = now;
            return { kind: 'pending', buffer: [...this.buffer] };
        }
        this.buffer = [];
        return NONE;
    }
}

// Unit coverage for the Android TV web layer: the D-pad focus model
// (native/tvNavigation.js), the ten-foot viewport and overscan margins
// (native/tvLayout.js) and the animation profile (native/tvPerformance.js).
//
// These modules are the only part of the TV client that can be exercised without
// a device, so the fake DOM below models the parts they rely on: visibility
// checks, geometry, focus events and the settings the bootstrap publishes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const NATIVE = path.join(__dirname, '..', '..', 'native');
const source = name => fs.readFileSync(path.join(NATIVE, name), 'utf8');

/* ------------------------------------------------------------------ fake DOM */

class FakeClassList {
    constructor(...names) { this.names = new Set(names); }
    add(...names) { names.forEach(name => this.names.add(name)); }
    remove(...names) { names.forEach(name => this.names.delete(name)); }
    contains(name) { return this.names.has(name); }
    toggle(name, force) {
        const next = force === undefined ? !this.names.has(name) : Boolean(force);
        if (next) this.names.add(name); else this.names.delete(name);
        return next;
    }
    toString() { return [...this.names].join(' '); }
}

function compoundMatches(element, compound) {
    const not = compound.match(/:not\(([^)]*)\)/);
    if (not) {
        if (compoundMatches(element, not[1])) return false;
        compound = compound.replace(not[0], '');
    }
    const tokens = compound.match(/[a-zA-Z][\w-]*|#[^.#\[]+|\[[^\]]*\]|\.[^.#\[]+/g) || [];
    for (const token of tokens) {
        if (token.startsWith('#')) {
            if (element.id !== token.slice(1)) return false;
        } else if (token.startsWith('.')) {
            if (!element.classList.contains(token.slice(1))) return false;
        } else if (token.startsWith('[')) {
            const parsed = token.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
            if (!parsed) return false;
            const value = element.getAttribute(parsed[1]);
            if (value === null || value === undefined) return false;
            if (parsed[2] !== undefined && value !== parsed[2]) return false;
        } else if (element.tagName !== token.toUpperCase()) {
            return false;
        }
    }
    return true;
}

function matches(element, selector) {
    return String(selector).split(',').some(group => {
        const parts = group.trim().split(/\s+/).filter(Boolean);
        if (!parts.length || !compoundMatches(element, parts[parts.length - 1])) return false;
        let node = element.parentElement;
        for (let index = parts.length - 2; index >= 0; index--) {
            while (node && !compoundMatches(node, parts[index])) node = node.parentElement;
            if (!node) return false;
            node = node.parentElement;
        }
        return true;
    });
}

function makeStyle() {
    const properties = new Map();
    return {
        setProperty(name, value) { properties.set(name, value); },
        removeProperty(name) { properties.delete(name); },
        getPropertyValue(name) { return properties.get(name) || ''; },
        get values() { return Object.fromEntries(properties); }
    };
}

class FakeElement {
    constructor(tagName = 'div', classes = []) {
        this.tagName = tagName.toUpperCase();
        this.id = '';
        this.classList = new FakeClassList(...classes);
        this.attributes = new Map();
        this.dataset = {};
        this.style = makeStyle();
        this.children = [];
        this.parentElement = null;
        this.offsetParent = {};
        this.rect = { left: 0, top: 0, width: 10, height: 10 };
        this.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'static' };
        this.isConnected = false;
        this.disabled = false;
        this.isContentEditable = false;
        this.focused = false;
        this.clicks = 0;
    }

    get className() { return this.classList.toString(); }
    get content() { return this.attributes.get('content') || ''; }

    getAttribute(name) {
        if (name === 'id') return this.id || null;
        if (name === 'class') return this.className || null;
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'id') this.id = String(value);
    }

    removeAttribute(name) { this.attributes.delete(name); }

    getBoundingClientRect() {
        return {
            left: this.rect.left, top: this.rect.top,
            width: this.rect.width, height: this.rect.height,
            right: this.rect.left + this.rect.width,
            bottom: this.rect.top + this.rect.height
        };
    }

    appendChild(child) { this.children.push(child); child.parentElement = this; this.markConnected(); this.ownerDocument?.notifyMutation?.(); return child; }
    markConnected() { this.isConnected = true; this.children.forEach(item => item.markConnected()); }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }

    querySelectorAll(selector) {
        const found = [];
        const walk = node => {
            for (const child of node.children) {
                if (matches(child, selector)) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    matches(selector) { return matches(this, selector); }
    // The real DOM walks ancestors, and the focus layer depends on that: a card's
    // inner box resolves to the card, which is the whole point of the unit model.
    closest(selector) {
        let node = this;
        while (node) {
            if (matches(node, selector)) return node;
            node = node.parentElement;
        }
        return null;
    }

    focus() {
        const document = this.ownerDocument;
        document._focused = this;
        this.focused = true;
        document.dispatch('focusin', { target: this });
    }

    click() { this.clicks++; this.ownerDocument.dispatch('click', { target: this }); }
    scrollTo({left,top}) { if(left!=null)this.scrollLeft=left;if(top!=null)this.scrollTop=top; }
    dispatchEvent(e) { this.ownerDocument.dispatch(e.type,{target:this});return true; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    scrollIntoView() { this.scrolledIntoView = (this.scrolledIntoView || 0) + 1; }
}

class FakeDocument {
    constructor() {
        this.documentElement = new FakeElement('html');
        this.head = new FakeElement('head');
        this.body = new FakeElement('body');
        this.documentElement.ownerDocument = this;
        this.head.ownerDocument = this;
        this.body.ownerDocument = this;
        this.documentElement.appendChild(this.head);
        this.documentElement.appendChild(this.body);
        this._focused = this.body;
        this.listeners = new Map();
        this.observers = [];
        this.readyState = 'complete';
        this.markAll();
    }

    /**
     * The stop the layer is on. The layer marks it with its own class instead of moving
     * the browser's focus - measured on the device, focus() costs 34-46ms per press
     * because the engine restyles the whole document for :focus, so only editors and
     * dialog content take real focus. Tests read the marked stop; a page script that
     * calls focus() itself is still reflected, because the layer marks whatever the
     * focus event hands it.
     */
    get activeElement() {
        let marked = null;
        const walk = node => {
            if (marked) return;
            if (node.classList && typeof node.classList.contains === 'function' && node.classList.contains('tgs-tv-focus')) { marked = node; return; }
            node.children.forEach(walk);
        };
        walk(this.documentElement);
        return marked || this._focused || this.body;
    }

    markAll() {
        this.documentElement.ownerDocument = this;
        const assign = node => { node.ownerDocument = this; node.children.forEach(assign); };
        assign(this.documentElement);
    }

    createElement(tagName) { const element = new FakeElement(tagName); element.ownerDocument = this; return element; }
    querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getElementById(id) { return this.querySelector('#' + id); }

    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(listener);
    }

    /**
     * The focus layer keeps its candidate list until the document changes, so the
     * fixture has to model that change: on the box the MutationObserver is what tells
     * the layer to re-enumerate. Without this the fake DOM would freeze the list at
     * whatever existed three seconds after startup, and every test that adds an element
     * afterwards would fail for the wrong reason.
     */
    notifyMutation() {
        for (const observer of (this.observers || []).slice()) {
            try { observer.callback([], observer); } catch (error) { /* keep the others alive */ }
        }
    }

    dispatch(type, event) {
        for (const listener of this.listeners.get(type) || []) {
            try { listener(event); } catch (error) { /* keep other listeners alive */ }
        }
    }
}

/** Builds a viewport, document and module context with the given TV bootstrap. */
function createWorld({ tv = true, settings = { tv: { uiScale: 1280, overscan: 2.5, animations: 'reduced' } }, width = 1920, height = 1080 } = {}) {
    const document = new FakeDocument();
    const windowListeners = new Map();
    const window = {
        document,
        jmpInfo: { tv, settings },
        innerWidth: width,
        innerHeight: height,
        devicePixelRatio: 1,
        addEventListener(type, listener) {
            if (!windowListeners.has(type)) windowListeners.set(type, new Set());
            windowListeners.get(type).add(listener);
        },
        removeEventListener(type, listener) { windowListeners.get(type)?.delete(listener); },
        dispatchEvent(event) { for (const listener of windowListeners.get(event.type) || []) listener(event); },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    };
    // The page is a hash-routed single-page app, so the layer reads location/history
    // to decide whether a back press steps a page or closes the client.
    const location = { hash: '#!/home' };
    const history = {
        length: 1,
        backs: 0,
        back() { this.backs++; location.hash = '#!/home'; window.dispatchEvent({ type: 'hashchange' }); }
    };
    window.location = location;
    window.history = history;
    const context = {
        window, document, location, history,
        getComputedStyle: element => element.computed || { visibility: 'visible', display: 'block', opacity: '1', position: 'static' },
        setTimeout, clearTimeout, console, Promise, Date, Math, Number, Object, String, Array, JSON, Set, Map,
        Event: class { constructor(type, options) { this.type = type; this.bubbles = !!(options && options.bubbles); } },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; }
            observe() { if (!document.observers.includes(this)) document.observers.push(this); }
            disconnect() { const index = document.observers.indexOf(this); if (index >= 0) document.observers.splice(index, 1); }
        }
    };
    context.globalThis = context;
    vm.createContext(context);
    return { context, document, window, location, history };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Adds a focusable element to the document body at a fixed rectangle. */
function add(world, { tag = 'button', id = '', classes = [], rect, visible = true, disabled = false, ariaHidden = false, tabindex = null } = {}) {
    const element = world.document.createElement(tag);
    if (id) element.setAttribute('id', id);
    classes.forEach(name => element.classList.add(name));
    if (tabindex !== null) element.setAttribute('tabindex', String(tabindex));
    if (disabled) element.disabled = true;
    if (ariaHidden) element.setAttribute('aria-hidden', 'true');
    element.rect = rect;
    if (!visible) {
        element.offsetParent = null;
        element.computed = { visibility: 'hidden', display: 'block', opacity: '1', position: 'static' };
    }
    world.document.body.appendChild(element);
    world.document.markAll();
    return element;
}

/* ------------------------------------------------------------------ tvNavigation */

async function navigation(options = {}) {
    const world = createWorld(options);
    vm.runInContext(source('tvNavigation.js'), world.context);
    await delay(0);
    return { ...world, nav: world.window.TigerestTvNav };
}

test('the focus layer stays inert when the page was not loaded by the TV build', async () => {
    const { nav, document } = await navigation({ tv: false });
    assert.equal(nav.isActive(), false);
    assert.equal(document.documentElement.classList.contains('tgs-tv'), false);
});

test('up from an episode returns to the same column of the preceding season even above the viewport', async () => {
    const world = await navigation();
    const panel = world.document.createElement('section');
    world.document.body.appendChild(panel);
    const season = top => {
        const section = world.document.createElement('section'), rail = world.document.createElement('div');
        section.classList.add('tgs-episode-season');
        rail.classList.add('tgs-episode-rail');
        panel.appendChild(section); section.appendChild(rail);
        for (let i = 0; i < 2; i++) {
            const ep = world.document.createElement('button');
            ep.classList.add('tgs-episode');
            ep.rect = { left: i*200, top, width: 180, height: 140 };
            rail.appendChild(ep);
        }
        return rail.children;
    };
    const first = season(-400), second = season(220);
    add(world, { rect: {left:200,top:15,width:180,height:40} });
    second[1].classList.add('btnPlay');
    world.nav.focusFirst();
    assert.equal(world.nav.current() === second[1], true, 'start on the second episode of the lower row');
    world.nav.key('move', 'up');
    assert.equal(world.nav.current() === first[1], true, 'an on-screen control must not steal the move');
});

test('a grid neighbour in the same row wins over a closer item out of the row', async () => {
    const world = await navigation();
    const above = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    const left = add(world, { rect: { left: 0, top: 200, width: 100, height: 100 } });
    const right = add(world, { rect: { left: 200, top: 200, width: 100, height: 100 } });
    // A small element below and to the right of the current row: the aligned
    // neighbour must still win, and the row-2 entry must be reachable by "down".
    const diagonal = add(world, { rect: { left: 140, top: 420, width: 20, height: 20 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, above);
    world.nav.key('move', 'down');
    assert.equal(world.document.activeElement, left);
    assert.equal(world.nav.key('move', 'right'), true);
    assert.equal(world.document.activeElement, right, 'the aligned neighbour must win');
    assert.equal(diagonal.clicks, 0);
});

test('a container the page never made focusable is given a tabindex', async () => {
    const world = await navigation();
    const cover = add(world, { classes: ['tg-cover'], rect: { left: 0, top: 0, width: 100, height: 100 } });
    const card = add(world, { tag: 'div', classes: ['card'], rect: { left: 0, top: 200, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, cover);
    assert.equal(cover.getAttribute('tabindex'), null, 'a real button needs no help');
    world.nav.key('move', 'down');
    assert.equal(world.document.activeElement, card);
    assert.equal(card.getAttribute('tabindex'), '-1', 'the container becomes programmatically focusable');
});

test('a nearby header control never steals a left/right press from the row', async () => {
    const world = await navigation();
    // Measured on the real client: the injected header buttons are 64px tall and
    // end a few pixels above a cover row, which made them closer by centre
    // distance than the next cover in the row.
    const coverA = add(world, { classes: ['tg-cover'], rect: { left: 8, top: 101, width: 180, height: 260 } });
    const coverB = add(world, { classes: ['tg-cover'], rect: { left: 204, top: 101, width: 180, height: 260 } });
    const update = add(world, { id: 'tigerest-update-button', rect: { left: 122, top: 32, width: 64, height: 64 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, coverA);
    world.nav.key('move', 'right');
    assert.equal(world.document.activeElement, coverB, 'the row neighbour wins over the closer header control');
    assert.equal(update.clicks, 0);
});

test('a dead end keeps the focus where it is', async () => {
    const world = await navigation();
    const only = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, only);
    assert.equal(world.nav.key('move', 'right'), false);
    assert.equal(world.document.activeElement, only);
});

test('moving focus marks the target and clears the previous ring', async () => {
    const world = await navigation();
    const first = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    const second = add(world, { rect: { left: 200, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.ok(first.classList.contains(world.nav.focusClass));
    world.nav.key('move', 'right');
    assert.ok(!first.classList.contains(world.nav.focusClass), 'the old ring is removed');
    assert.ok(second.classList.contains(world.nav.focusClass));
    // A target that is already inside the visible band is *not* scrolled into view:
    // measured, scrolling on every press made Emby's virtual scroller rebuild a row each
    // time, and the next press then had to pay for that rebuild.
    assert.equal(second.scrolledIntoView || 0, 0, 'an already-visible target is not scrolled');
});

test('hidden, disabled and aria-hidden elements are never focused', async () => {
    const world = await navigation();
    add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    const hidden = add(world, { rect: { left: 200, top: 0, width: 100, height: 100 }, visible: false });
    const disabled = add(world, { rect: { left: 400, top: 0, width: 100, height: 100 }, disabled: true });
    const ariaHidden = add(world, { rect: { left: 600, top: 0, width: 100, height: 100 }, ariaHidden: true });
    const reachable = add(world, { rect: { left: 800, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    world.nav.key('move', 'right');
    assert.equal(world.document.activeElement, reachable);
    assert.equal(hidden.clicks + disabled.clicks + ariaHidden.clicks, 0);
});

test('a page script focusing a header control does not keep the focus there', async () => {
    const world = await navigation();
    // The login form renders and takes the focus.
    const username = add(world, { tag: 'input', classes: ['txtUserName', 'emby-input'], rect: { left: 500, top: 400, width: 400, height: 48 } });
    world.nav.reseed();
    assert.equal(world.document.activeElement, username);
    // The injected plugin mounts later and focuses its own header button.
    const header = add(world, { classes: ['headerButton'], rect: { left: 1700, top: 30, width: 64, height: 64 } });
    header.focus();
    assert.equal(world.document.activeElement, username, 'the focus is pulled back onto the form');
    // A press that would have to travel 800px sideways to reach header chrome
    // leaves the focus where the viewer is looking instead.
    world.nav.key('move', 'up');
    assert.equal(world.document.activeElement, username, 'a far off-axis header control must not steal the press');
    // A header control that really does line up is still reachable.
    const alignedHeader = add(world, { classes: ['headerButton'], rect: { left: 520, top: 30, width: 64, height: 64 } });
    world.nav.key('move', 'up');
    assert.equal(world.document.activeElement, alignedHeader);
    username.focus();
    assert.equal(world.document.activeElement, username, 'once the viewer drives the focus, page focus wins');
});

test('a late-rendering form takes the focus from the header chrome', async () => {
    const world = await navigation();
    // What the login page looks like first: only the injected header buttons exist.
    const header = add(world, { classes: ['headerButton'], rect: { left: 1700, top: 30, width: 64, height: 64 } });
    world.nav.reseed();
    assert.equal(world.document.activeElement, header, 'the seeder starts on whatever exists');
    // The single-page app then renders its form.
    const username = add(world, { tag: 'input', classes: ['txtUserName', 'emby-input'], rect: { left: 500, top: 400, width: 400, height: 48 } });
    world.nav.reseed();
    assert.equal(world.document.activeElement, username, 'the form is promoted once it appears');
    // Once the viewer drives the focus themselves the seeder must stop interfering.
    world.nav.key('move', 'up');
    const driven = world.document.activeElement;
    world.nav.reseed();
    assert.equal(world.document.activeElement, driven, 'a viewer-driven focus is left alone');
});

test('activating a field asks the client for a remote-friendly text dialog and writes the result back', async () => {
    const world = createWorld();
    const asked = [];
    // The box has no keyboard: the native side owns text entry.
    world.window.tigerestAndroidApi = { system: { requestTextInput: async (initial, label, password) => { asked.push({ initial, label, password }); return 'typed-by-remote'; } } };
    vm.runInContext(source('tvNavigation.js'), world.context);
    await delay(0);
    const nav = world.window.TigerestTvNav;
    const field = add(world, { tag: 'input', rect: { left: 0, top: 0, width: 300, height: 40 } });
    field.value = '';
    field.setAttribute('id', 'embyinput0');
    // Emby marks the field up with a separate label; the id must not become the title.
    const label = world.document.createElement('label');
    label.setAttribute('for', 'embyinput0');
    label.textContent = '用户名';
    world.document.body.appendChild(label);
    world.document.markAll();
    const events = [];
    field.dispatchEvent = function (event) { events.push(event.type); return true; };
    nav.focusFirst();
    assert.equal(world.document.activeElement, field);
    assert.equal(nav.key('activate'), true);
    await delay(0);
    assert.deepEqual(asked, [{ initial: '', label: '用户名', password: false }], 'the label and the password flag reach the native dialog');
    assert.equal(field.value, 'typed-by-remote', 'the dialog result is written into the page field');
    assert.deepEqual(events, ['input', 'change'], 'the page is told the value changed so its own form validation runs');
    assert.equal(nav.isEditing(), false, 'the in-page caret path is not used when the client can type for us');
});

test('a cancelled native dialog leaves the field untouched', async () => {
    const world = createWorld();
    world.window.tigerestAndroidApi = { system: { requestTextInput: async () => null } };
    vm.runInContext(source('tvNavigation.js'), world.context);
    await delay(0);
    const nav = world.window.TigerestTvNav;
    const field = add(world, { tag: 'input', rect: { left: 0, top: 0, width: 300, height: 40 } });
    field.value = 'keep-me';
    nav.focusFirst();
    nav.key('activate');
    await delay(0);
    assert.equal(field.value, 'keep-me');
});

test('a login page seeds the first username field, not the header', async () => {
    const world = await navigation();
    add(world, { classes: ['headerButton'], rect: { left: 1700, top: 30, width: 64, height: 64 } });
    const username = add(world, { tag: 'input', classes: ['txtUserName', 'emby-input'], rect: { left: 500, top: 400, width: 400, height: 48 } });
    add(world, { tag: 'input', classes: ['txtPassword', 'emby-input'], rect: { left: 500, top: 470, width: 400, height: 48 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, username, 'the username field takes the first focus');
});

test('a press never travels far off-axis when nothing lines up', async () => {
    const world = await navigation();
    // Measured on the television: this exact shape moved the focus 854px sideways.
    const cover = add(world, { tag: 'button', classes: ['tg-cover'], rect: { left: 291, top: 532, width: 88, height: 130 } });
    const more = add(world, { tag: 'button', classes: ['tg-home-more'], rect: { left: 1145, top: 504, width: 70, height: 22 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, cover, 'the cover row seeds first');
    // The "more" link sits just off the end of the row and is reachable.
    world.nav.key('move', 'right');
    assert.equal(world.document.activeElement, more);
    // Down from there the only candidate is the far-away cover: the press must not
    // drag the focus 766px sideways. false is the established "the focus did not
    // move" result, which native already consumed the key for either way.
    assert.equal(world.nav.key('move', 'down'), false);
    assert.equal(world.document.activeElement, more, 'the far-away cover must not steal a down press');
});

test('a press still reaches a candidate that is only slightly off-axis', async () => {
    const world = await navigation();
    const current = add(world, { tag: 'button', classes: ['card'], rect: { left: 0, top: 0, width: 200, height: 100 } });
    // Below and offset by less than the focused element's own width.
    const below = add(world, { tag: 'button', classes: ['card'], rect: { left: 120, top: 200, width: 200, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, current);
    world.nav.key('move', 'down');
    assert.equal(world.document.activeElement, below, 'a roughly-aligned neighbour is still reachable');
});

test('an aligned neighbour wins over a nearer unaligned one', async () => {
    const world = await navigation();
    const current = add(world, { tag: 'button', classes: ['card'], rect: { left: 0, top: 0, width: 200, height: 100 } });
    const aligned = add(world, { tag: 'button', classes: ['card'], rect: { left: 0, top: 300, width: 200, height: 100 } });
    // Closer vertically, but to the side of the current column.
    const nearer = add(world, { tag: 'button', classes: ['card'], rect: { left: 300, top: 150, width: 200, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, current);
    world.nav.key('move', 'down');
    assert.equal(world.document.activeElement, aligned, 'the same column wins even though the other card is closer');
    assert.notEqual(world.document.activeElement, nearer);
});

test('a re-render keeps the focus near where it was, not at the first item', async () => {
    const world = await navigation();
    const first = add(world, { tag: 'button', classes: ['card'], rect: { left: 0, top: 0, width: 100, height: 100 } });
    const middle = add(world, { tag: 'button', classes: ['card'], rect: { left: 200, top: 0, width: 100, height: 100 } });
    const third = add(world, { tag: 'button', classes: ['card'], rect: { left: 400, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    world.nav.key('move', 'right');
    world.nav.key('move', 'right');
    assert.equal(world.document.activeElement, third);
    // Emby's virtual scroller swaps the focused node out from under the viewer.
    third.isConnected = false;
    third.offsetParent = null;
    third.computed = { visibility: 'hidden', display: 'block', opacity: '1', position: 'static' };
    world.nav.reseed();
    assert.equal(world.document.activeElement, middle, 'the focus returns next to where it was, not to the first card');
    assert.notEqual(world.document.activeElement, first);
});

test('a route change hands the focus from header chrome to the page content', async () => {
    const world = await navigation();
    const header = add(world, { tag: 'button', classes: ['headerButton'], rect: { left: 40, top: 10, width: 64, height: 64 } });
    world.document.activeElement = header;
    header.classList.add(world.nav.focusClass);
    world.nav.key('move', 'right');       // the viewer drives the focus, latching userDriven
    world.location.hash = '#!/tv?parentId=1';
    world.window.dispatchEvent({ type: 'hashchange' });
    const content = add(world, { tag: 'button', classes: ['card'], rect: { left: 400, top: 200, width: 200, height: 300 } });
    world.nav.reseed();
    assert.equal(world.document.activeElement, content, 'late content is adopted after a route change');
});

test('back steps one page and only closes the client at the root route', async () => {
    const world = await navigation();
    add(world, { tag: 'button', classes: ['card'], rect: { left: 0, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.nav.handleBack(), 'root', 'the fixture starts on a root route');
    world.location.hash = '#!/tv?parentId=11012';
    world.history.length = 6;
    assert.equal(world.nav.handleBack(), 'navigated', 'a sub-page steps back instead of closing');
    assert.equal(world.history.backs, 1);
    assert.equal(world.nav.handleBack(), 'navigated', 'an impatient second press does not walk back a second page');
    assert.equal(world.history.backs, 1);
});

test('a poster grid steps straight down instead of drifting left', async () => {
    const world = await navigation();
    // Measured on the television: cards are 199 wide on a 199 pitch, so horizontal
    // neighbours overlap by a hair. Three columns used to qualify as "aligned" and
    // the tie went to the leftmost, walking the focus 198px left per down press.
    const current = add(world, { tag: 'button', classes: ['card', 'virtualScrollItem'], rect: { left: 242, top: 316, width: 199, height: 346 } });
    const belowLeft = add(world, { tag: 'button', classes: ['card', 'virtualScrollItem'], rect: { left: 44, top: 661, width: 199, height: 346 } });
    const belowSame = add(world, { tag: 'button', classes: ['card', 'virtualScrollItem'], rect: { left: 242, top: 661, width: 199, height: 346 } });
    add(world, { tag: 'button', classes: ['card', 'virtualScrollItem'], rect: { left: 440, top: 661, width: 199, height: 346 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, current);
    world.nav.key('move', 'down');
    assert.equal(world.document.activeElement, belowSame, 'the card directly below wins');
    assert.notEqual(world.document.activeElement, belowLeft);
});

test('an open page overlay owns the focus and back closes it', async () => {
    const world = await navigation();
    const behind = add(world, { tag: 'button', classes: ['card'], rect: { left: 600, top: 300, width: 199, height: 346 } });
    const drawer = add(world, { classes: ['mainDrawer'], rect: { left: 25, top: 88, width: 307, height: 610 } });
    for (let i = 0; i < 4; i++) {
        const item = add(world, { tag: 'button', classes: ['listItem'], rect: { left: 40, top: 106 + i * 49, width: 259, height: 42 } });
        drawer.appendChild(item);
    }
    world.document.markAll();
    world.nav.focusFirst();
    world.nav.reseed();
    assert.ok(drawer.contains(world.document.activeElement), 'the focus moves into the overlay');
    const first = world.document.activeElement;
    world.nav.key('move', 'down');
    const second = world.document.activeElement;
    assert.ok(drawer.contains(second), 'a direction press stays inside the overlay');
    assert.notEqual(second, first);
    assert.notEqual(second, behind, 'the content behind the overlay is not reachable');
    // Back closes the overlay instead of navigating or closing the client.
    assert.equal(world.nav.handleBack(), 'closed');
    assert.ok(drawer.classList.contains('hide'));
    assert.equal(world.nav.handleBack(), 'root', 'with the overlay gone the root route closes the client');
});

test('activating clicks the focused element and leaves inputs in caret mode', async () => {
    const world = await navigation();
    const button = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.equal(world.nav.key('activate'), true);
    assert.equal(button.clicks, 1);

    const input = add(world, { tag: 'input', rect: { left: 0, top: 200, width: 300, height: 40 } });
    input.value = 'abcd';
    input.selectionStart = 4;
    input.selectionEnd = 4;
    world.nav.focusFirst();
    world.nav.move('down');
    assert.equal(world.document.activeElement, input);
    world.nav.key('activate');
    assert.equal(world.nav.isEditing(), true);
    assert.equal(input.clicks, 0, 'an input is not clicked into a caret position');
    world.nav.key('move', 'left');
    assert.equal(input.selectionStart, 3, 'the caret steps instead of moving focus');
    assert.equal(world.nav.handleBack(), 'closed', 'back leaves caret mode first');
    assert.equal(world.nav.isEditing(), false);
});

/* --- activation: the control *inside* the unit is what gets clicked --------- */
//
// Emby renders a library card as `.card > .cardBox > button.cardContent`. A click
// travels up the tree, so clicking the container does nothing: measured on the box,
// `.cardBox.click()` left the route at `#!/tv?parentId=…` while `.cardContent.click()`
// opened `#!/item?id=…`. Every press of OK on a poster was a no-op before this.

test('an Emby card is activated through the control inside it, not the container', async () => {
    const world = await navigation();
    const card = add(world, { tag: 'div', classes: ['card'], rect: { left: 0, top: 0, width: 300, height: 400 } });
    const content = world.document.createElement('button');
    content.classList.add('itemAction', 'cardContent');
    content.rect = { left: 0, top: 0, width: 300, height: 300 };
    card.appendChild(content);
    world.document.markAll();
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, card, 'the card stays the single stop');
    assert.equal(world.nav.key('activate'), true);
    assert.equal(content.clicks, 1, 'the inner control is what navigates');
    assert.equal(card.clicks, 0, 'the container is never the activation target');
});

test('the multi-select checkbox is the activation target only while selecting', async () => {
    const world = await navigation();
    const card = add(world, { tag: 'div', classes: ['card'], rect: { left: 0, top: 0, width: 300, height: 400 } });
    const box = world.document.createElement('input');
    box.classList.add('chkItemSelect');
    // A real checkbox always states its type; a missing one means "text" to the DOM,
    // which is exactly how a checkbox ended up being treated as a text field.
    box.type = 'checkbox';
    box.rect = { left: 4, top: 4, width: 32, height: 32 };
    const content = world.document.createElement('button');
    content.classList.add('cardContent');
    content.rect = { left: 0, top: 0, width: 300, height: 300 };
    card.appendChild(content);
    card.appendChild(box);
    world.document.markAll();

    // Outside selection mode the checkbox still exists in the DOM (and still looks
    // visible to the checks), so clicking it would silently enter select mode instead
    // of opening the item - which is exactly what happened on the device.
    world.nav.focusFirst();
    assert.equal(world.nav.key('activate'), true);
    assert.equal(content.clicks, 1, 'outside selection mode the card action is clicked');
    assert.equal(box.clicks, 0, 'the checkbox is not touched outside selection mode');

    // In selection mode the checkbox *is* the stop, so activating it toggles the item.
    world.document.documentElement.classList.add('withMultiSelect');
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, box, 'the checkbox is the stop in selection mode');
    world.nav.key('activate');
    assert.equal(box.clicks, 1);
});

test('the seeded focus lands on the card unit, not on the inner box', async () => {
    const world = await navigation();
    const card = add(world, { tag: 'div', classes: ['card'], rect: { left: 0, top: 0, width: 300, height: 400 } });
    const inner = world.document.createElement('div');
    inner.classList.add('cardBox');
    inner.rect = { left: 0, top: 0, width: 300, height: 300 };
    card.appendChild(inner);
    world.document.markAll();
    // `.cardBox` is the seed selector, `.card` is the unit the highlight is painted on.
    // Seeding used to skip that normalisation, so the class landed on a node no
    // stylesheet rule matched and the grid had no visible highlight at all.
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, card);
    assert.ok(card.classList.contains(world.nav.focusClass));
    assert.ok(!inner.classList.contains(world.nav.focusClass), 'the inner box must not carry the ring');
});

/* --- direction keys, scrolling and the fixed header ------------------------- */

/** A page with a fixed header, a scrollable content area and cards in it. */
function scrollingPage(world, { scrollTop, headerButtonLeft = 600 } = {}) {
    const header = add(world, { tag: 'header', classes: ['skinHeader'], rect: { left: 0, top: 0, width: 1280, height: 88 } });
    header.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'fixed' };
    const headerButton = world.document.createElement('button');
    headerButton.classList.add('headerButton');
    headerButton.rect = { left: headerButtonLeft, top: 12, width: 64, height: 64 };
    header.appendChild(headerButton);
    const scroller = world.document.createElement('div');
    scroller.classList.add('itemView');
    scroller.rect = { left: 0, top: 0, width: 1280, height: 720 };
    scroller.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'absolute', overflowY: 'scroll' };
    scroller.scrollTop = scrollTop;
    scroller.scrollHeight = 3000;
    scroller.clientHeight = 720;
    world.document.body.appendChild(scroller);
    const card = (classes, top) => {
        const element = world.document.createElement('div');
        classes.forEach(name => element.classList.add(name));
        element.rect = { left: 44, top, width: 300, height: 300 };
        scroller.appendChild(element);
        return element;
    };
    world.document.markAll();
    return {
        header,
        headerButton,
        scroller,
        upper: card(['card'], 63),
        lower: card(['card'], 800)
    };
}

test('a card hidden behind the fixed header is scrolled into view before it is focused', async () => {
    const world = await navigation({ height: 720 });
    const page = scrollingPage(world, { scrollTop: 600 });
    // Start on the card above the fold; the one below it is off-screen entirely.
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, page.upper);
    world.nav.move('down');
    assert.equal(world.document.activeElement, page.lower, 'the off-screen card is reached');
    // Minimal scroll: the card's bottom edge is brought just inside the band (720) with
    // the 12px of room the highlight needs, instead of scrolling a whole screen.
    assert.equal(page.scroller.scrollTop, 600 + (800 + 300) - 720 + 12, 'the list scrolled just enough to show it');

    world.nav.move('up');
    assert.equal(world.document.activeElement, page.upper, 'up moves within the list');
    assert.ok(page.scroller.scrollTop < 1300, 'the page scrolled up instead of leaving the list');
    assert.equal(page.headerButton.clicks, 0);
    const focused = world.document.activeElement;
    assert.equal(focused.closest('.skinHeader'), null, 'the focus never lands on header chrome while the list can still scroll');
});

test('down centres a partially visible library row so the virtual grid can mount its successor', async () => {
    const world = await navigation({ height: 720 });
    const page = scrollingPage(world, { scrollTop: 0 });
    page.scroller.classList.add('vertical-wrap');
    page.upper.rect = { left: 76, top: 231, width: 223, height: 390 };
    page.lower.rect = { left: 76, top: 621, width: 223, height: 390 };
    page.upper.focus();
    assert.equal(world.nav.move('down'), true);
    assert.equal(world.nav.current(), page.lower);
    assert.equal(page.scroller.scrollTop, 412, 'row centre 816 should move to the middle of the usable band (404)');
});

test('the header lane is reachable from the first visible row, not only at scrollTop 0', async () => {
    const world = await navigation({ height: 720 });
    // 8811px into a 681-item library - the exact state the viewer was in when the tab
    // row turned out to be unreachable: escaping to the header used to require the
    // scroller to be back at scrollTop <= 1.
    const page = scrollingPage(world, { scrollTop: 8811 });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, page.upper, 'the first stop is the top card');
    assert.equal(world.nav.key('move', 'up'), true, 'up escapes to the header lane');
    assert.equal(world.document.activeElement, page.headerButton);
});

test('up stays in the content while a row is still above the focused one', async () => {
    const world = await navigation({ height: 720 });
    const page = scrollingPage(world, { scrollTop: 8811 });
    world.nav.focusFirst();
    world.nav.move('down');
    assert.equal(world.document.activeElement, page.lower, 'the row below is reached');
    world.nav.move('up');
    assert.equal(world.document.activeElement, page.upper, 'up returns to the row above inside the list');
    assert.ok(page.scroller.scrollTop < 8811, 'the list scrolled to reveal it instead of leaving the content');
});

test('the drawer class cannot stay behind after the drawer is gone', async () => {
    const world = await navigation();
    const drawer = add(world, { tag: 'div', classes: ['mainDrawer', 'hide'], rect: { left: 0, top: 0, width: 0, height: 0 } });
    drawer.computed = { visibility: 'visible', display: 'none', opacity: '1', position: 'fixed' };
    world.document.documentElement.classList.add('tgs-tv-drawer-open');
    // A click that closes the drawer never passes through key(), so the layer re-syncs
    // after it; a stale class is what kept the old content-shift rules applied.
    const something = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    something.click();
    await delay(320);
    assert.equal(world.document.documentElement.classList.contains('tgs-tv-drawer-open'), false);
});

/* --- the enumeration budget ------------------------------------------------- */

test('enumerating candidates does not ask for a computed style per element', async () => {
    const world = await navigation();
    // Thirty controls: a per-element style query would show up immediately.
    for (let i = 0; i < 30; i++)
        add(world, { rect: { left: 0, top: i * 60, width: 200, height: 50 } });
    let asked = 0;
    const original = world.context.getComputedStyle;
    world.context.getComputedStyle = element => { asked++; return original(element); };
    const list = world.nav.candidates();
    world.context.getComputedStyle = original;
    assert.equal(list.length, 30, 'every control is still a stop');
    // One `getComputedStyle` per element measured 0.2ms on the box - 69ms for the 336
    // elements of a library route, which was the whole per-press stall.
    assert.ok(asked <= 6, `the enumeration asked for a handful of styles at most (asked ${asked})`);
});

test('the candidate list is reused while the document is unchanged', async () => {
    const world = await navigation();
    add(world, { rect: { left: 0, top: 0, width: 200, height: 50 } });
    const first = world.nav.candidates();
    assert.equal(world.nav.state().structureDirty, false, 'the first enumeration clears the dirty flag');
    const second = world.nav.candidates();
    assert.equal(first, second, 'the same list object is handed back without re-enumerating');
    add(world, { rect: { left: 0, top: 100, width: 200, height: 50 } });
    // `state()` reads the lists itself, so the dirty flag is checked through the result:
    // the new control appears only if the enumeration ran again.
    const third = world.nav.candidates();
    assert.notEqual(third, first, 'a DOM change produces a fresh list');
    assert.equal(third.length, 2, 'and the control added after the first enumeration is in it');
});

test('inline text links are pruned from the stops but survive in the fallback list', async () => {
    const world = await navigation();
    add(world, { tag: 'div', classes: ['card'], rect: { left: 0, top: 0, width: 300, height: 400 } });
    // The item page's studio / genre / 更多 links: measured 72x24, 32x24 and 35x25 on the
    // box, and every one of them used to be selectable with the remote. Emby marks them
    // `.emby-button` as well as `.button-link`, which is what let them back in when the
    // known-control exemption was tested first.
    const link = world.document.createElement('a');
    link.setAttribute('href', '#!/items?genre=1');
    link.classList.add('button-link', 'emby-button');
    link.rect = { left: 320, top: 0, width: 32, height: 24 };
    world.document.body.appendChild(link);
    world.document.markAll();
    assert.ok(!world.nav.candidates().includes(link), 'the text link is not a stop');
    assert.ok(world.nav.candidates(true).includes(link), 'the fallback list can still reach it');
});

test('left/right walks the tab strip and scrolls it to an off-screen tab', async () => {
    const world = await navigation({ width: 400, height: 720 });
    const header = world.document.createElement('header');
    header.classList.add('skinHeader');
    header.rect = { left: 0, top: 0, width: 400, height: 60 };
    header.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'fixed' };
    const strip = world.document.createElement('div');
    strip.classList.add('tabs-viewmenubar-slider');
    strip.rect = { left: 0, top: 20, width: 400, height: 40 };
    strip.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'static', overflowX: 'auto' };
    strip.scrollLeft = 0;
    strip.scrollWidth = 800;
    strip.clientWidth = 400;
    header.appendChild(strip);
    world.document.body.appendChild(header);
    const tabs = [];
    for (let i = 0; i < 4; i++) {
        const tab = world.document.createElement('button');
        tab.classList.add('emby-tab-button');
        tab.rect = { left: i * 220, top: 20, width: 96, height: 32 };
        strip.appendChild(tab);
        tabs.push(tab);
    }
    world.document.markAll();
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, tabs[0], 'the strip seeds on its first tab');
    assert.equal(world.nav.key('move', 'right'), true);
    assert.equal(world.document.activeElement, tabs[1], 'the next tab in the strip takes the focus');
    assert.equal(strip.scrollLeft, 0, 'a tab that is already visible does not move the strip');
    world.nav.key('move', 'right');
    assert.equal(world.document.activeElement, tabs[2], 'the following tab takes the focus');
    assert.ok(strip.scrollLeft > 0, 'the strip scrolled to bring the off-screen tab into view');
});

test('left/right inside the header lane does not fall into the content below', async () => {
    const world = await navigation({ height: 720 });
    const header = add(world, { tag: 'header', classes: ['skinHeader'], rect: { left: 0, top: 0, width: 1280, height: 88 } });
    header.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'fixed' };
    const iconA = world.document.createElement('button');
    iconA.classList.add('headerButton');
    iconA.rect = { left: 50, top: 10, width: 64, height: 64 };
    const iconB = world.document.createElement('button');
    iconB.classList.add('headerButton');
    iconB.rect = { left: 300, top: 10, width: 64, height: 64 };
    header.appendChild(iconA);
    header.appendChild(iconB);
    const scroller = world.document.createElement('div');
    scroller.classList.add('itemView');
    scroller.rect = { left: 0, top: 88, width: 1280, height: 632 };
    scroller.computed = { visibility: 'visible', display: 'block', opacity: '1', position: 'absolute', overflowY: 'scroll' };
    scroller.scrollHeight = 3000;
    scroller.clientHeight = 632;
    const contentButton = world.document.createElement('button');
    contentButton.classList.add('emby-button');
    contentButton.rect = { left: 150, top: 400, width: 140, height: 60 };
    scroller.appendChild(contentButton);
    world.document.body.appendChild(scroller);
    world.document.markAll();

    world.nav.focusFirst();
    assert.equal(world.document.activeElement, iconA, 'the header seeds first');
    // Measured on the box: with the focus in the header, right skipped the tab row and a
    // later left dropped into the sort toolbar under the header.
    assert.equal(world.nav.key('move', 'right'), true);
    assert.equal(world.document.activeElement, iconB, 'the next header icon takes the focus');
    assert.equal(world.nav.key('move', 'down'), true);
    assert.equal(world.document.activeElement, contentButton, 'down leaves the header for the content');
});

test('suspending the layer drops the ring and ignores keys while the player is up', async () => {
    const world = await navigation();
    const card = add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    assert.ok(card.classList.contains(world.nav.focusClass));
    world.nav.suspend();
    assert.ok(!card.classList.contains(world.nav.focusClass));
    assert.equal(world.nav.key('move', 'right'), false);
    world.nav.resume();
    assert.ok(world.document.activeElement === card);
});

test('back closes an open dialog before the page history', async () => {
    const world = await navigation();
    add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    let closed = 0;
    const dialog = add(world, { tag: 'dialog', id: 'tigerest-header-menu', rect: { left: 0, top: 0, width: 10, height: 10 } });
    dialog.setAttribute('open', '');
    dialog.close = () => { closed++; };
    world.nav.focusFirst();
    assert.equal(world.nav.handleBack(), 'closed');
    assert.equal(closed, 1);
    assert.equal(world.nav.handleBack(), 'root', 'nothing left to close, and a fixture route has no history');
});

test('back leaves the settings overlay by pressing its own close control', async () => {
    const world = await navigation();
    const overlay = add(world, { id: 'tigerest-settings-overlay', rect: { left: 0, top: 0, width: 100, height: 100 } });
    const close = add(world, { classes: ['tgs-close'], rect: { left: 0, top: 0, width: 10, height: 10 } });
    world.document.body.appendChild(close);
    world.document.markAll();
    overlay.appendChild(close);
    add(world, { rect: { left: 500, top: 0, width: 10, height: 10 } });
    world.nav.focusFirst();
    assert.equal(world.nav.handleBack(), 'closed');
    assert.equal(close.clicks, 1);
});

test('a held key does not repeat faster than the page can settle', async () => {
    const world = await navigation();
    add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    add(world, { rect: { left: 200, top: 0, width: 100, height: 100 } });
    add(world, { rect: { left: 400, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    world.nav.key('move', 'right', true);
    const afterFirst = world.document.activeElement;
    world.nav.key('move', 'right', true);
    assert.equal(world.document.activeElement, afterFirst, 'a repeat inside the guard window is swallowed');
    await delay(60);
    world.nav.key('move', 'right', true);
    assert.notEqual(world.document.activeElement, afterFirst, 'a repeat after the window still moves');
});

test('focus driven by the page itself is tracked and ringed', async () => {
    const world = await navigation();
    add(world, { rect: { left: 0, top: 0, width: 100, height: 100 } });
    const card = add(world, { classes: ['card'], rect: { left: 200, top: 0, width: 100, height: 100 } });
    world.nav.focusFirst();
    card.focus();
    assert.equal(world.nav.current(), card);
    assert.ok(card.classList.contains(world.nav.focusClass));
});

test('the gallery cover is the seeded first focus on a home page', async () => {
    const world = await navigation();
    add(world, { classes: ['headerButton'], rect: { left: 0, top: 0, width: 60, height: 60 } });
    const cover = add(world, { classes: ['tg-cover'], rect: { left: 0, top: 200, width: 200, height: 300 } });
    world.nav.focusFirst();
    assert.equal(world.document.activeElement, cover);
});

/* ------------------------------------------------------------------ tvLayout */

test('hidden first server option does not send initial focus to the update button', async () => {
    const world = await navigation();
    add(world, {classes:['headerButton'],rect:{left:10,top:10,width:56,height:56}});
    add(world, {classes:['server-option'],rect:{left:0,top:0,width:0,height:0}});
    const visible=add(world,{classes:['server-option'],rect:{left:50,top:60,width:240,height:100}});
    world.nav.focusFirst(); assert.equal(world.nav.current(),visible);
});

async function layout(options = {}) {
    const world = createWorld(options);
    vm.runInContext(source('tvLayout.js'), world.context);
    await delay(0);
    return { ...world, layout: world.window.TigerestTvLayout };
}

test('the TV viewport is narrowed but never widened', async () => {
    const wide = await layout({ width: 1920, height: 1080 });
    assert.equal(wide.layout.isActive(), true);
    assert.equal(wide.layout.layoutWidth(), 1280);
    assert.equal(wide.document.documentElement.classList.contains(wide.layout.tvClass), true);
    assert.match(wide.document.querySelector('meta[name="viewport"]').content, /width=1280/);

    const narrow = await layout({ width: 960, height: 540 });
    assert.equal(narrow.layout.layoutWidth(), 960, 'a narrow TV keeps its own width');
    assert.match(narrow.document.querySelector('meta[name="viewport"]').content, /width=960/);
});

test('the layout width never leaves the desktop breakpoints', async () => {
    const world = await layout({ width: 700, height: 400, settings: { tv: { uiScale: 1920, overscan: 2.5 } } });
    assert.equal(world.layout.layoutWidth(), 700, 'a viewport narrower than the floor is not widened');
});

test('the layout respects the user scale setting', async () => {
    const world = await layout({ width: 1920, height: 1080, settings: { tv: { uiScale: 960, overscan: 0 } } });
    assert.equal(world.layout.layoutWidth(), 960);
});

test('overscan margins are computed in pixels from both axes', async () => {
    const world = await layout({ width: 1920, height: 1080, settings: { tv: { uiScale: 1280, overscan: 5 } } });
    const style = world.document.documentElement.style.values;
    assert.equal(style['--tgs-tv-overscan-x'], '64px', '5% of the 1280 layout width');
    assert.equal(style['--tgs-tv-overscan-y'], '54px', '5% of the viewport height');
    assert.equal(style['--tgs-tv-overscan-percent'], '5%');
});

test('an out of range or malformed overscan setting falls back to the default', async () => {
    for (const overscan of [40, -1, 'wide', undefined]) {
        const world = await layout({ width: 1920, height: 1080, settings: { tv: { uiScale: 1280, overscan } } });
        assert.equal(world.document.documentElement.style.values['--tgs-tv-overscan-x'], '64px', `overscan ${overscan}`);
    }
});

test('the page annotates the native window metrics with the measured viewport', async () => {
    const world = await layout({ width: 1920, height: 1080 });
    assert.equal(world.window.tigerestWindowMetrics.tv.nativeWidth, 1920);
    assert.equal(world.window.tigerestWindowMetrics.tv.viewportWidth, 1920, 'measured before the viewport is narrowed');
    assert.equal(world.window.tigerestWindowMetrics.tv.target, 1280);
});

test('the layout layer stays inert off TV', async () => {
    const world = await layout({ tv: false });
    assert.equal(world.layout.isActive(), false);
    assert.equal(world.document.documentElement.classList.contains('tgs-tv'), false);
    assert.equal(world.document.querySelector('meta[name="viewport"]'), null);
});

/* ------------------------------------------------------------------ tvPerformance */

test('the TV performance profile is on for TV unless the user asks for full animation', async () => {
    for (const [animations, expected] of [['reduced', true], ['full', false], [undefined, true]]) {
        const world = createWorld({ settings: { tv: { animations } } });
        vm.runInContext(source('tvPerformance.js'), world.context);
        await delay(0);
        assert.equal(world.window.tigerestReducedMotion(), expected, `animations=${animations}`);
        assert.equal(world.window.tigerestTvPerformance(), expected);
        assert.equal(world.document.documentElement.classList.contains('tgs-tv-perf'), expected);
    }
});

test('the performance profile never engages off TV', async () => {
    const world = createWorld({ tv: false, settings: { tv: { animations: 'reduced' } } });
    vm.runInContext(source('tvPerformance.js'), world.context);
    await delay(0);
    assert.equal(world.window.tigerestReducedMotion(), false);
    assert.equal(world.document.documentElement.classList.contains('tgs-tv-perf'), false);
});

test('an explicit reduced-motion preference still wins outside TV', async () => {
    const world = createWorld({ tv: false });
    world.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    vm.runInContext(source('tvPerformance.js'), world.context);
    await delay(0);
    assert.equal(world.window.tigerestReducedMotion(), true);
});

import test from 'node:test';
import assert from 'node:assert/strict';

// Chrome stub with an in-memory bookmarks tree for reconcileTree tests.
function makeChromeMock(bookmarks) {
    function proxy() {
        const f = function () { return proxy(); };
        return new Proxy(f, { get: (t, p) => (p === Symbol.toPrimitive ? () => '' : proxy()), apply: () => proxy() });
    }
    const mock = proxy();
    const bmProxy = new Proxy(bookmarks, {
        get: (target, prop) => {
            if (prop in target) {
                const v = target[prop];
                return typeof v === 'function' ? v.bind(target) : v;
            }
            return proxy();
        },
    });
    const real = { bookmarks: bmProxy };
    return new Proxy(mock, { get: (t, prop) => (real[prop] || proxy()) });
}

class FakeBookmarks {
    constructor() {
        this.nodes = new Map();
        this.seq = 1;
        this.add({ title: 'root', id: 'BAR' }, null);
        this.add({ title: 'Speed Dial', id: 'SD' }, 'BAR');
    }
    add(node, parentId) {
        const id = node.id || ('n' + (this.seq++));
        const n = { id, parentId, title: node.title || '', url: node.url || null, children: [] };
        this.nodes.set(id, n);
        if (parentId) this.nodes.get(parentId).children.push(id);
        return id;
    }
    tree(id) {
        const n = this.nodes.get(id);
        return {
            id: n.id, parentId: n.parentId || undefined, title: n.title, url: n.url || undefined,
            type: n.url ? 'bookmark' : 'folder',
            index: n.parentId ? this.nodes.get(n.parentId).children.indexOf(id) : 0,
            children: n.children.map(c => this.tree(c)),
        };
    }
    get(id) { return this.nodes.has(id) ? Promise.resolve([this.tree(id)]) : Promise.reject(new Error('not found')); }
    getSubTree(id) { return this.nodes.has(id) ? Promise.resolve([this.tree(id)]) : Promise.reject(new Error('not found')); }
    create({ parentId, title, url }) {
        const id = this.add({ title, url }, parentId);
        return Promise.resolve(this.tree(id));
    }
    update(id, { title }) {
        const n = this.nodes.get(id); n.title = title;
        return Promise.resolve(this.tree(id));
    }
    move(id, { parentId, index }) {
        const n = this.nodes.get(id);
        if (!n) return Promise.reject(new Error('not found'));
        if (parentId && parentId !== n.parentId) {
            const old = this.nodes.get(n.parentId).children;
            old.splice(old.indexOf(id), 1);
            n.parentId = parentId;
            this.nodes.get(parentId).children.push(id);
        }
        const arr = this.nodes.get(n.parentId).children;
        arr.splice(arr.indexOf(id), 1);
        const at = index === undefined ? arr.length : Math.max(0, Math.min(index, arr.length));
        arr.splice(at, 0, id);
        return Promise.resolve(this.tree(id));
    }
    remove(id) {
        const n = this.nodes.get(id); if (!n) return Promise.resolve();
        const arr = this.nodes.get(n.parentId).children;
        arr.splice(arr.indexOf(id), 1);
        this.nodes.delete(id);
        return Promise.resolve();
    }
    removeTree(id) {
        const n = this.nodes.get(id); if (!n) return Promise.resolve();
        if (n.parentId) {
            const sib = this.nodes.get(n.parentId).children;
            const i = sib.indexOf(id);
            if (i >= 0) sib.splice(i, 1);
        }
        [...n.children].forEach(c => this.removeTree(c));
        this.nodes.delete(id);
        return Promise.resolve();
    }
}

const fake = new FakeBookmarks();
globalThis.chrome = makeChromeMock(fake);
const { __testHooks } = await import('../src/background.js');
const { reconcileTree } = __testHooks;

test('reconcileTree fixes nesting, dedupes URLs, removes leftovers and restores order', async () => {
    // existing: Dev(A), Dup(B, A dup), Outside(X)
    fake.add({ title: 'Dev', id: 'Dev' }, 'SD');
    fake.add({ title: 'A', url: 'https://a.com', id: 'A' }, 'Dev');
    fake.add({ title: 'Dup', id: 'Dup' }, 'SD');
    fake.add({ title: 'B', url: 'https://b.com', id: 'B' }, 'Dup');
    fake.add({ title: 'A-dup', url: 'https://a.com', id: 'A2' }, 'Dup');
    fake.add({ title: 'X', url: 'https://x.com', id: 'X' }, 'SD');

    const desired = {
        type: 'folder', title: 'Speed Dial', children: [
            { type: 'bookmark', title: 'B', url: 'https://b.com' },
            { type: 'folder', title: 'Dev', children: [
                { type: 'bookmark', title: 'A renamed', url: 'https://a.com' },
                { type: 'bookmark', title: 'C', url: 'https://c.com' },
            ] },
        ],
    };
    await reconcileTree('SD', desired);
    const root = fake.tree('SD');
    assert.equal(root.children.length, 2);
    const [first, second] = root.children;
    assert.equal(first.type, 'bookmark');
    assert.equal(first.url, 'https://b.com');
    assert.equal(second.title, 'Dev');
    assert.deepEqual(second.children.map(c => c.url), ['https://a.com', 'https://c.com']);
    assert.equal(second.children[0].title, 'A renamed');
    assert.equal(root.children.some(c => c.title === 'Dup' || c.title === 'X'), false);
    const all = JSON.stringify(root);
    assert.equal((all.match(/https:\/\/a\.com/g) || []).length, 1);
});

test('reconcileTree creates nested folders and keeps existing folder identity', async () => {
    fake.add({ title: 'Work', id: 'Work' }, 'SD');
    const desired = {
        type: 'folder', title: 'Speed Dial', children: [
            { type: 'folder', title: 'Work', children: [
                { type: 'folder', title: 'Sub', children: [
                    { type: 'bookmark', title: 'D', url: 'https://d.com' },
                ] },
            ] },
        ],
    };
    await reconcileTree('SD', desired);
    const root = fake.tree('SD');
    assert.equal(root.children.length, 1);
    assert.equal(root.children[0].id, 'Work');
    assert.equal(root.children[0].children[0].title, 'Sub');
    assert.equal(root.children[0].children[0].children[0].url, 'https://d.com');
});

import test from 'node:test';
import assert from 'node:assert/strict';

// minimal chrome stub so background.js can be imported in Node
function makeProxy() {
    const f = function () { return makeProxy(); };
    return new Proxy(f, {
        get: (t, prop) => {
            if (prop === Symbol.toPrimitive) return () => '';
            return makeProxy();
        },
        apply: () => makeProxy(),
    });
}
if (!globalThis.chrome) globalThis.chrome = makeProxy();

const { __testHooks } = await import('../src/background.js');
const { mergeSnapshots, parseSnapshot, convertLegacyYasdToV4 } = __testHooks;

const bm = (url, title = 't') => ({ type: 'bookmark', title, url });
const snap = (children, extra = {}) => ({
    app: 'up-speed-dial',
    formatVersion: 4,
    tree: { type: 'folder', title: 'Speed Dial', children },
    settings: extra.settings || {},
    thumbnails: extra.thumbnails || {},
    prefs: extra.prefs || {},
});
const urls = (tree) => {
    const out = [];
    const walk = (n) => {
        if (n.type === 'bookmark') out.push(n.url);
        else (n.children || []).forEach(walk);
    };
    walk(tree);
    return out.sort();
};

test('legacy yasd flat backup converts to nested v4 tree', async () => {
    const legacy = {
        yasd: {
            version: 3,
            exportedAt: '2026-01-01T00:00:00.000Z',
            settings: { showClock: true },
            folders: [
                { id: 'f1', title: 'Dev', index: 0, parentFolderid: null },
                { id: 'f2', title: 'Sub', index: 0, parentFolderid: 'f1' },
            ],
            bookmarks: [
                { id: 'b1', title: 'A', url: 'https://a.com', index: 0, folderid: 'f2' },
                { id: 'b2', title: 'B', url: 'https://b.com', index: 0, folderid: 'root-id' },
            ],
            dials: [{ 'https://a.com': { thumbnails: ['data:x'], bgColor: '#fff' } }],
        },
    };
    const s = convertLegacyYasdToV4(legacy.yasd);
    assert.equal(s.tree.children[0].type, 'folder');
    assert.equal(s.tree.children[0].title, 'Dev');
    assert.equal(s.tree.children[0].children[0].title, 'Sub');
    assert.equal(s.tree.children[0].children[0].children[0].url, 'https://a.com');
    assert.equal(s.thumbnails['https://a.com'].thumbnail, 'data:x');
    const parsed = await parseSnapshot(legacy);
    assert.equal(parsed.formatVersion, 4);
    assert.equal(parsed.settings.showClock, true);
});

test('merge keeps local/remote adds, applies deletes, no false conflicts', () => {
    const base = snap([bm('https://a.com', 'A'), bm('https://b.com', 'B')]);
    const local = snap([bm('https://a.com', 'A'), bm('https://c.com', 'C')]); // removed b, added c
    const remote = snap([bm('https://a.com', 'A'), bm('https://b.com', 'B'), bm('https://d.com', 'D')]); // added d
    const { snapshot, stats } = mergeSnapshots(local, remote, base);
    assert.deepEqual(urls(snapshot.tree), ['https://a.com', 'https://c.com', 'https://d.com']);
    assert.equal(stats.conflicts, 0);
});

test('remote delete propagates when local is unchanged', () => {
    const base = snap([bm('https://a.com'), bm('https://b.com')]);
    const local = snap([bm('https://a.com'), bm('https://b.com')]);
    const remote = snap([bm('https://a.com')]);
    const { snapshot, stats } = mergeSnapshots(local, remote, base);
    assert.deepEqual(urls(snapshot.tree), ['https://a.com']);
    assert.equal(stats.conflicts, 0);
});

test('local change vs remote change on same dial: local wins and conflict counted', () => {
    const base = snap([bm('https://a.com', 'A')]);
    const local = snap([bm('https://a.com', 'A-local')]);
    const remote = snap([bm('https://a.com', 'A-remote')]);
    const { snapshot, stats } = mergeSnapshots(local, remote, base);
    assert.equal(snapshot.tree.children[0].title, 'A-local');
    assert.equal(stats.conflicts, 1);
});

test('local change vs remote delete keeps local and counts a conflict', () => {
    const base = snap([bm('https://a.com', 'A')]);
    const local = snap([bm('https://a.com', 'A-local')]);
    const remote = snap([]);
    const { snapshot, stats } = mergeSnapshots(local, remote, base);
    assert.deepEqual(urls(snapshot.tree), ['https://a.com']);
    assert.equal(stats.conflicts, 1);
});

test('folders merge by path and preserve nesting', () => {
    const base = snap([]);
    const local = snap([{ type: 'folder', title: 'Dev', children: [bm('https://a.com')] }]);
    const remote = snap([{ type: 'folder', title: 'Dev', children: [bm('https://b.com')] }]);
    const { snapshot } = mergeSnapshots(local, remote, null);
    const dev = snapshot.tree.children.find(c => c.title === 'Dev');
    assert.ok(dev);
    assert.deepEqual(dev.children.map(c => c.url).sort(), ['https://a.com', 'https://b.com']);
});

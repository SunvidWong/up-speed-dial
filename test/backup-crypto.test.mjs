// test/backup-crypto.test.mjs — node:test unit tests for the shared crypto module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptJson, decryptJson, isEncryptedEnvelope } from '../src/shared/backup-crypto.mjs';

test('encryptJson produces a self-describing envelope', async () => {
    const snapshot = { yasd: { bookmarks: [{ url: 'https://example.com' }], exportedAt: new Date().toISOString() } };
    const envelope = await encryptJson(snapshot, 'correct horse battery staple');
    assert.equal(isEncryptedEnvelope(envelope), true);
    assert.equal(envelope.v, 1);
    assert.ok(envelope.salt.length > 0);
    assert.ok(envelope.iv.length > 0);
    assert.ok(envelope.ct.length > 0);
});

test('decryptJson round-trips the original value', async () => {
    const snapshot = { a: 1, b: ['x', 'y'], nested: { ok: true } };
    const envelope = await encryptJson(snapshot, 'passphrase-123');
    const restored = await decryptJson(envelope, 'passphrase-123');
    assert.deepEqual(restored, snapshot);
});

test('decryptJson rejects a wrong passphrase', async () => {
    const envelope = await encryptJson({ secret: 'value' }, 'right-password');
    await assert.rejects(() => decryptJson(envelope, 'wrong-password'));
});

test('isEncryptedEnvelope returns false for plain objects', () => {
    assert.equal(isEncryptedEnvelope({ yasd: { version: 3 } }), false);
    assert.equal(isEncryptedEnvelope(null), false);
    assert.equal(isEncryptedEnvelope(undefined), false);
    assert.equal(isEncryptedEnvelope('string'), false);
});

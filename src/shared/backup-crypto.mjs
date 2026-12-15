// backup-crypto.mjs
// Pure, dependency-free WebCrypto helpers for end-to-end encrypted backups.
// Works in both the extension service worker and Node.js (>= 20, via
// globalThis.crypto.subtle), so it is directly unit-testable.

'use strict';

const PBKDF2_ITERATIONS = 150000;
const KEY_LENGTH_BITS = 256;
const SALT_BYTES = 16;
const IV_BYTES = 12;

const te = new TextEncoder();
const td = new TextDecoder();

function bytesToBase64(bytes) {
    const str = String.fromCharCode(...bytes);
    return btoa(str);
}

function base64ToBytes(b64) {
    const str = atob(b64);
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
        bytes[i] = str.charCodeAt(i);
    }
    return bytes;
}

function randomBytes(n) {
    const bytes = new Uint8Array(n);
    crypto.getRandomValues(bytes);
    return bytes;
}

async function deriveKey(passphrase, saltBytes) {
    const baseKey = await crypto.subtle.importKey(
        'raw',
        te.encode(passphrase),
        'PBKDF2',
        false,
        ['deriveKey']
    );
    return crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt: saltBytes,
            iterations: PBKDF2_ITERATIONS,
            hash: 'SHA-256',
        },
        baseKey,
        { name: 'AES-GCM', length: KEY_LENGTH_BITS },
        false,
        ['encrypt', 'decrypt']
    );
}

/**
 * Encrypt a JSON-serialisable value into a self-describing envelope.
 * @param {*} value
 * @param {string} passphrase
 * @returns {Promise<{v:number, salt:string, iv:string, ct:string}>}
 */
export async function encryptJson(value, passphrase) {
    if (!passphrase) throw new Error('encryptJson: missing passphrase');
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const key = await deriveKey(passphrase, salt);
    const plaintext = te.encode(JSON.stringify(value));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    return {
        v: 1,
        salt: bytesToBase64(salt),
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(ciphertext)),
    };
}

/**
 * Decrypt an envelope produced by encryptJson.
 * @param {{salt:string, iv:string, ct:string}} envelope
 * @param {string} passphrase
 * @returns {Promise<*>}
 */
export async function decryptJson(envelope, passphrase) {
    if (!passphrase) throw new Error('decryptJson: missing passphrase');
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.ct);
    const key = await deriveKey(passphrase, salt);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(td.decode(plaintext));
}

/** True when a value looks like an encrypted backup envelope. */
export function isEncryptedEnvelope(value) {
    return !!value && typeof value === 'object' && value.v === 1 &&
        typeof value.salt === 'string' && typeof value.iv === 'string' && typeof value.ct === 'string';
}

// eslint.config.js — flat config for ESLint 9.
// The extension is plain JS (no build step): this config lints the worker
// (module), the new-tab/offscreen classic scripts, shared ES modules and tools.
import js from '@eslint/js';

const globals = {
    // browser + extension runtime
    chrome: 'readonly',
    browser: 'readonly',
    window: 'readonly',
    document: 'readonly',
    navigator: 'readonly',
    location: 'readonly',
    history: 'readonly',
    URL: 'readonly',
    URLSearchParams: 'readonly',
    Blob: 'readonly',
    FormData: 'readonly',
    FileReader: 'readonly',
    Image: 'readonly',
    OffscreenCanvas: 'readonly',
    fetch: 'readonly',
    crypto: 'readonly',
    atob: 'readonly',
    btoa: 'readonly',
    TextEncoder: 'readonly',
    TextDecoder: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    requestAnimationFrame: 'readonly',
    cancelAnimationFrame: 'readonly',
    performance: 'readonly',
    console: 'readonly',
    // vendored globals injected by <script> tags
    Coloris: 'readonly',
    Sortable: 'readonly',
    $: 'readonly',
};

export default [
    { ignores: ['src/js/lib/**', 'src/css/**', 'node_modules/**'] },
    js.configs.recommended,
    {
        files: ['src/**/*.js', 'tools/**/*.mjs', 'test/**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals,
        },
        rules: {
            'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
            'no-undef': 'warn',
            'no-empty': 'warn',
        },
    },
];

/// <reference types="vite/client" />

/**
 * The frontend's own version and optional CI build metadata, replaced at build
 * time by vite's `define`. See vite.config.ts.
 */
declare const __APP_VERSION__: string;
declare const __APP_CHANNEL__: string;
declare const __GIT_SHA__: string;
declare const __BUILD_DATE__: string;

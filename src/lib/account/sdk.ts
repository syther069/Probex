/**
 * Loads `./circle` and with it the Circle SDK (about 210 KB gzip) on first use: a sign-in, a restore, a send or a
 * pending-operation check. Pages never download it at load. Import only types from `./circle` statically.
 */
export const loadAccountSdk = () => import('./circle');

/** Starts the download early, for example when the pointer reaches the sign-in button. Errors surface on real use. */
export const preloadAccountSdk = () => { void loadAccountSdk().catch(() => {}); };

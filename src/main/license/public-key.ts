// Public key the app uses to check activation keys (Ed25519, SPKI PEM).
// This is ArsalSoft's real public key. The matching private key stays with Arslan,
// outside this repo. Only the public key belongs here. Never put a private key in this repo.
//
// To change it: npm run license:keygen -- <folder outside this repo>, paste the printed key.

export const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEApnYvjI9TBblcO+7K5JT+Cnv3BEqjeI16uS87S0N7t64=
-----END PUBLIC KEY-----
`;

/** True only while a test key is in place. The lock screen shows a warning then. */
export const PUBLIC_KEY_IS_TEST = false;

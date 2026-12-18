// Public key the app uses to check activation keys (Ed25519, SPKI PEM).
//
// THIS IS A TEST KEY. Before giving the app to a shop, replace it with the real one:
//   npm run license:keygen -- <folder outside this repo>
// then paste the printed public key below and set PUBLIC_KEY_IS_TEST to false.
// Only the public key belongs here. Never put a private key in this repo.

export const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA9tHvgh7sb3jorxwF7+zyNkPp6F+sCwtL6TBiDcPSEDM=
-----END PUBLIC KEY-----
`;

/** True while the key above is the test key. The lock screen shows a warning then. */
export const PUBLIC_KEY_IS_TEST = true;

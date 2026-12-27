// Password hashing for admin accounts. Cloudflare Workers has no Node crypto/bcrypt/argon2 --
// this uses Web Crypto's PBKDF2 (crypto.subtle), which ships in the Workers runtime already,
// instead of a native-binding npm dependency that wouldn't run here anyway (see next-session
// notes: confirmed no such library is in apps/backend/package.json).
const ITERATIONS = 100_000;
const HASH_ALGO = "SHA-256";
const KEY_LENGTH_BITS = 256;
const SALT_LENGTH_BYTES = 16;

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of arr) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveBits(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<ArrayBuffer> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: HASH_ALGO },
    keyMaterial,
    KEY_LENGTH_BITS,
  );
}

export interface HashedPassword {
  hash: string; // base64
  salt: string; // base64
  iterations: number;
}

export async function hashPassword(password: string): Promise<HashedPassword> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH_BYTES));
  const bits = await deriveBits(password, salt, ITERATIONS);
  return { hash: toBase64(bits), salt: toBase64(salt), iterations: ITERATIONS };
}

// Re-derives the hash with the stored salt/iterations and compares byte-by-byte (not
// short-circuiting on the first mismatch) rather than comparing base64 strings directly.
export async function verifyPassword(
  password: string,
  stored: { hash: string; salt: string; iterations: number },
): Promise<boolean> {
  const salt = fromBase64(stored.salt);
  const candidateBits = await deriveBits(password, salt, stored.iterations);
  const candidate = new Uint8Array(candidateBits);
  const expected = fromBase64(stored.hash);
  if (candidate.length !== expected.length) return false;
  let diff = 0;
  // `?? 0` here only satisfies noUncheckedIndexedAccess -- the length check above already
  // guarantees both arrays have a defined byte at every index in this loop.
  for (let i = 0; i < candidate.length; i++) diff |= (candidate[i] ?? 0) ^ (expected[i] ?? 0);
  return diff === 0;
}

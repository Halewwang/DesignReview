import crypto from "node:crypto";
const format = "scrypt";
const version = "v1";
const parameters = "N=16384,r=8,p=1";
const saltBytes = 16;
const derivedKeyBytes = 32;
const minimumCodePoints = 10;
const maximumCodePoints = 256;
const processDummyAccessCode = crypto.randomBytes(32).toString("base64url");
const processDummyAccessCodeHash = hashAccessCode(processDummyAccessCode);
let accessCodeVerificationObserver: (() => void) | undefined;

export async function hashAccessCode(code: string): Promise<string> {
  assertAccessCodeLength(code);
  const salt = crypto.randomBytes(saltBytes);
  const derivedKey = await deriveKey(code, salt);
  return [format, version, parameters, salt.toString("base64url"), derivedKey.toString("base64url")].join("$");
}

export async function verifyAccessCode(code: string, encodedHash: string): Promise<boolean> {
  if (!isAccessCodeLengthValid(code)) return false;
  const parsed = parseEncodedHash(encodedHash);
  if (!parsed) return false;
  const derivedKey = await deriveKey(code, parsed.salt, true);
  return derivedKey.length === parsed.derivedKey.length && crypto.timingSafeEqual(derivedKey, parsed.derivedKey);
}

export async function verifyAccessCodeWithFallback(code: string, encodedHash?: string): Promise<boolean> {
  const validCode = isAccessCodeLengthValid(code);
  const stored = parseEncodedHash(encodedHash ?? "");
  const fallback = parseEncodedHash(await processDummyAccessCodeHash);
  if (!fallback) throw new Error("访问码验证初始化失败");
  const parsed = stored ?? fallback;
  const derivedKey = await deriveKey(validCode ? code : processDummyAccessCode, parsed.salt, true);
  return Boolean(stored && validCode && derivedKey.length === stored.derivedKey.length && crypto.timingSafeEqual(derivedKey, stored.derivedKey));
}

export function setAccessCodeVerificationObserverForTest(observer: (() => void) | undefined) {
  accessCodeVerificationObserver = observer;
}

function assertAccessCodeLength(code: string) {
  if (!isAccessCodeLengthValid(code)) throw new Error("访问码长度必须为 10 至 256 个 Unicode 字符");
}

function isAccessCodeLengthValid(code: unknown) {
  if (typeof code !== "string") return false;
  const length = Array.from(code).length;
  return length >= minimumCodePoints && length <= maximumCodePoints;
}

async function deriveKey(code: string, salt: Buffer, observe = false) {
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(code, salt, derivedKeyBytes, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, derivedKey) => {
      if (error) return reject(error);
      if (observe) accessCodeVerificationObserver?.();
      resolve(derivedKey);
    });
  });
}

function parseEncodedHash(encodedHash: string): { salt: Buffer; derivedKey: Buffer } | undefined {
  if (typeof encodedHash !== "string") return undefined;
  const [formatName, formatVersion, encodedParameters, encodedSalt, encodedDerivedKey, ...extra] = encodedHash.split("$");
  if (extra.length || formatName !== format || formatVersion !== version || encodedParameters !== parameters) return undefined;
  if (!encodedSalt || !encodedDerivedKey || !/^[A-Za-z0-9_-]+$/.test(encodedSalt) || !/^[A-Za-z0-9_-]+$/.test(encodedDerivedKey)) return undefined;
  try {
    const salt = Buffer.from(encodedSalt, "base64url");
    const derivedKey = Buffer.from(encodedDerivedKey, "base64url");
    if (salt.length !== saltBytes || derivedKey.length !== derivedKeyBytes) return undefined;
    return { salt, derivedKey };
  } catch {
    return undefined;
  }
}

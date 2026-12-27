const DEFAULT_HKDF_INFO = 'linky-ai-provider-key-v1'
const IV_LENGTH = 12
const MIN_CIPHERTEXT_BYTES = IV_LENGTH + 16
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw new Error('密钥密文格式无效。')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function deriveAesKey(secret: string, hkdfInfo: string): Promise<CryptoKey> {
  const normalized = secret.trim()
  if (normalized.length < 32) {
    throw new Error('加密主密钥长度至少需要 32 个字符。')
  }
  const sourceKey = await crypto.subtle.importKey('raw', encoder.encode(normalized), 'HKDF', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode(hkdfInfo),
    },
    sourceKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptApiKey(
  secret: string,
  keyId: string,
  plaintext: string,
  hkdfInfo = DEFAULT_HKDF_INFO,
): Promise<string> {
  if (!keyId.trim()) throw new Error('密钥 ID 不能为空。')
  if (!plaintext) throw new Error('待加密的 API Key 不能为空。')
  const aesKey = await deriveAesKey(secret, hkdfInfo)
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(keyId) },
    aesKey,
    encoder.encode(plaintext),
  )
  const combined = new Uint8Array(iv.byteLength + encrypted.byteLength)
  combined.set(iv, 0)
  combined.set(new Uint8Array(encrypted), iv.byteLength)
  return bytesToBase64(combined)
}

export async function decryptApiKey(
  secret: string,
  keyId: string,
  ciphertext: string,
  hkdfInfo = DEFAULT_HKDF_INFO,
): Promise<string> {
  if (!keyId.trim()) throw new Error('密钥 ID 不能为空。')
  const bytes = base64ToBytes(ciphertext)
  if (bytes.byteLength <= MIN_CIPHERTEXT_BYTES) {
    throw new Error('密钥密文长度无效。')
  }
  const aesKey = await deriveAesKey(secret, hkdfInfo)
  const decrypted = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(0, IV_LENGTH),
      additionalData: encoder.encode(keyId),
    },
    aesKey,
    bytes.slice(IV_LENGTH),
  )
  return decoder.decode(decrypted)
}

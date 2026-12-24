import { readFile } from 'node:fs/promises'
import { importSPKI, jwtVerify, type CryptoKey } from 'jose'
import { z } from 'zod'
import { config } from '../config/index.js'

const claimsSchema = z.object({
  sub: z.string().min(1).max(100),
  room: z.string().min(1).max(100),
  jti: z.string().min(1).max(100),
  iat: z.number(),
  role: z.enum(['host', 'participant']).default('participant'),
  name: z.string().trim().min(1).max(64).optional(),
})

let publicKey: CryptoKey | undefined
const usedTokens = new Map<string, number>()

export async function loadJoinTokenKey() {
  publicKey = await importSPKI(await readFile(config.auth.publicKeyPath, 'utf8'), 'EdDSA')
}

export async function verifyJoinToken(token: string) {
  if (!publicKey) throw new Error('Join token key not loaded')
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ['EdDSA'],
    issuer: 'nops-main-api',
    audience: 'nops-sfu',
    maxTokenAge: '2m',
  })
  const parsed = claimsSchema.safeParse(payload)
  if (!parsed.success) throw new Error('Invalid token claims')
  const claims = parsed.data

  const now = Date.now()
  for (const [jti, expiresAt] of usedTokens) if (expiresAt <= now) usedTokens.delete(jti)

  if (usedTokens.has(claims.jti)) throw new Error('Token already used')
  usedTokens.set(claims.jti, (claims.iat + 120) * 1000)
  return claims
}

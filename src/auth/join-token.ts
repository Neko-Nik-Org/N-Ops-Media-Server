import { readFile } from 'node:fs/promises'
import { importSPKI, jwtVerify, type CryptoKey } from 'jose'
import { z } from 'zod'
import { config } from '../config/index.js'

const claimsSchema = z.object({
  sub: z.string().min(1).max(100),
  room: z.string().min(1).max(100),
  jti: z.string().min(1).max(100),
})

let publicKey: CryptoKey | undefined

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
  return claimsSchema.parse(payload)
}

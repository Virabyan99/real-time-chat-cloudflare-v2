import { redis } from '@/lib/redis'
import type { MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getCookie } from 'hono/cookie'

export type AuthContext = {
  roomId: string
  token: string
  connected: string[]
}

export type AuthEnv = {
  Variables: { auth: AuthContext }
}

export const authMiddleware: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const roomId = c.req.query('roomId')
  const token = getCookie(c, 'x-auth-token')

  if (!roomId || !token) {
    throw new HTTPException(401, { message: 'Missing token or roomId' })
  }

  const connected = await redis.hget<string[]>(`meta:${roomId}`, 'connected')

  if (!connected?.includes(token)) {
    throw new HTTPException(401, { message: 'Invalid token' })
  }

  c.set('auth', { roomId, token, connected })
  await next()
}

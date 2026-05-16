import { redis } from '@/lib/redis'
import { Hono } from 'hono'
import { handle } from 'hono/vercel'
import { HTTPException } from 'hono/http-exception'
import { zValidator } from '@hono/zod-validator'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { authMiddleware, type AuthEnv } from './auth'
import { Message, realtime } from '@/lib/realtime'

const ROOM_TTL_SECONDS = 60 * 10

const roomIdQuery = z.object({ roomId: z.string() })

const rooms = new Hono<AuthEnv>()
  .post('/create', async (c) => {
    const roomId = nanoid()
    await redis.hset(`meta:${roomId}`, {
      connected: [],
      createdAt: Date.now(),
    })
    await redis.expire(`meta:${roomId}`, ROOM_TTL_SECONDS)
    return c.json({ roomId })
  })
  .get('/ttl', zValidator('query', roomIdQuery), authMiddleware, async (c) => {
    const { roomId } = c.get('auth')
    const ttl = await redis.ttl(`meta:${roomId}`)
    return c.json({ ttl: ttl > 0 ? ttl : 0 })
  })
  .delete('/', zValidator('query', roomIdQuery), authMiddleware, async (c) => {
    const { roomId } = c.get('auth')
    await realtime.channel(roomId).emit('chat.destroy', { isDestroyed: true })
    await Promise.all([
      redis.del(roomId),
      redis.del(`meta:${roomId}`),
      redis.del(`messages:${roomId}`),
    ])
    return c.json({ ok: true })
  })

const messageBody = z.object({
  sender: z.string().max(100),
  text: z.string().max(1000),
})

const messages = new Hono<AuthEnv>()
  .post(
    '/',
    zValidator('query', roomIdQuery),
    zValidator('json', messageBody),
    authMiddleware,
    async (c) => {
      const { sender, text } = c.req.valid('json')
      const { roomId, token } = c.get('auth')

      const roomExists = await redis.exists(`meta:${roomId}`)
      if (!roomExists) {
        throw new HTTPException(404, { message: 'Room does not exist' })
      }

      const message: Message = {
        id: nanoid(),
        sender,
        text,
        timestamp: Date.now(),
        roomId,
      }

      await redis.rpush(`messages:${roomId}`, { ...message, token })
      await realtime.channel(roomId).emit('chat.message', message)

      const remaining = await redis.ttl(`meta:${roomId}`)
      await redis.expire(`messages:${roomId}`, remaining)
      await redis.expire(`history:${roomId}`, remaining)
      await redis.expire(roomId, remaining)

      return c.json({ ok: true })
    },
  )
  .get('/', zValidator('query', roomIdQuery), authMiddleware, async (c) => {
    const { roomId, token } = c.get('auth')
    const stored = await redis.lrange<Message & { token?: string }>(
      `messages:${roomId}`,
      0,
      -1,
    )
    return c.json({
      messages: stored.map((m) => ({
        ...m,
        token: m.token === token ? token : undefined,
      })),
    })
  })

const app = new Hono()
  .basePath('/api')
  .onError((err, c) => {
    if (err instanceof HTTPException) {
      if (err.status === 401) {
        return c.json({ error: 'Unauthorized' }, 401)
      }
      return err.getResponse()
    }
    console.error(err)
    return c.json({ error: 'Internal server error' }, 500)
  })
  .route('/room', rooms)
  .route('/messages', messages)

export const GET = handle(app)
export const POST = handle(app)
export const DELETE = handle(app)

export type AppType = typeof app

import { NextRequest, NextResponse } from 'next/server'
import { redis } from './lib/redis'
import { nanoid } from 'nanoid'

export const runtime = 'experimental-edge'

const BOT_UA =
  /bot|crawler|spider|preview|telegram|whatsapp|slack|discord|facebookexternalhit|twitterbot|linkedinbot|skype|googlebot|bingbot|yandex|embedly|quora|pinterest|vkshare|w3c_validator|redditbot|applebot|duckduckbot|baiduspider|semrushbot|ahrefsbot|mj12bot|petalbot|headlesschrome|phantomjs|puppeteer|playwright|chrome-lighthouse/i

export const middleware = async (req: NextRequest) => {
  const pathName = req.nextUrl.pathname
  const roomMatch = pathName.match(/^\/room\/([^/]+)$/)

  if (!roomMatch) {
    return NextResponse.redirect(new URL('/', req.url))
  }

  // Block link-preview bots from consuming a slot
  const ua = req.headers.get('user-agent') ?? ''
  if (!ua || BOT_UA.test(ua)) {
    return NextResponse.next()
  }

  const roomId = roomMatch[1]
  const meta = await redis.hgetall<{ connected: string[]; createdAt: number }>(
    `meta:${roomId}`,
  )

  if (!meta) {
    return NextResponse.redirect(new URL('/?error=room-not-found', req.url))
  }

  const existingToken = req.cookies.get('x-auth-token')?.value

  if (existingToken && meta.connected.includes(existingToken)) {
    return NextResponse.next()
  }
  if (meta.connected.length >= 2) {
    return NextResponse.redirect(new URL('/?error=room-full', req.url))
  }

  const response = NextResponse.next()
  const token = nanoid()

  response.cookies.set('x-auth-token', token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
  })

  await redis.hset(`meta:${roomId}`, { connected: [...meta.connected, token] })

  return response
}

export const config = {
  matcher: '/room/:path*',
}
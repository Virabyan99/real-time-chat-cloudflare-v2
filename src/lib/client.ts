import { hc } from 'hono/client'
import type { AppType } from '@/app/api/[[...slugs]]/route'

export const client = hc<AppType>('/', {
  init: { credentials: 'same-origin' },
})

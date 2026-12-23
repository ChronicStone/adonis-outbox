import { drizzle } from 'drizzle-orm/node-postgres'
import env from '#start/env'

export const db = drizzle({ connection: env.get('DATABASE_URL') })

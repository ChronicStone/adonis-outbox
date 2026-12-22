import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  DATABASE_URL: Env.schema.string(),
  STRIPE_WEBHOOK_SECRET: Env.schema.string(),
})

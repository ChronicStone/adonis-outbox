import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  DATABASE_URL: Env.schema.string(),
  MAILER_ENABLED: Env.schema.boolean.optional(),
  CRM_ENABLED: Env.schema.boolean.optional(),
})

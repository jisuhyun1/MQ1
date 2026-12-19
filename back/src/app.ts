import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import type { AiProvider } from './ai/provider.js'
import type { AppConfig } from './config.js'
import type { UserDataFactory } from './lib/userData.js'
import { requireAuth } from './middleware/auth.js'
import { errorHandler, notFound } from './middleware/errors.js'
import { analyzeRouter } from './routes/analyze.js'
import { healthRouter } from './routes/health.js'
import { meRouter } from './routes/me.js'
import { savedRouter } from './routes/saved.js'

export interface AppDeps {
  config: AppConfig
  userDataFactory: UserDataFactory
  ai: AiProvider
}

export function createApp({ config, userDataFactory, ai }: AppDeps) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // Render 프록시 뒤에서 실행

  app.use(helmet())
  // FRONTEND_ORIGIN 하나만 허용. 다른 출처에는 CORS 허용 헤더를 보내지 않는다.
  app.use(
    cors({
      origin: (origin, cb) => cb(null, origin === config.frontendOrigin),
      methods: ['GET', 'POST', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  )
  app.use(express.json({ limit: '100kb' }))
  app.use(express.urlencoded({ extended: false, limit: '20kb' }))

  const api = express.Router()
  api.use(healthRouter())
  api.use(requireAuth(userDataFactory))
  api.use(meRouter({ dailyLimit: config.dailyAnalysisLimit }))
  api.use(analyzeRouter({ ai, dailyLimit: config.dailyAnalysisLimit }))
  api.use(savedRouter())
  app.use('/api', api)

  app.use(notFound)
  app.use(errorHandler)
  return app
}

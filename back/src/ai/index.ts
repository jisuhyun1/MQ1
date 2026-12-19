import type { AppConfig } from '../config.js'
import { createGeminiProvider } from './gemini.js'
import { createMockProvider } from './mock.js'
import type { AiProvider } from './provider.js'

export type { AiProvider } from './provider.js'

export function createAiProvider(config: AppConfig): AiProvider {
  if (config.aiProvider === 'mock') return createMockProvider()
  // loadConfig가 gemini일 때 키 · 모델을 필수로 검사한다.
  return createGeminiProvider({ apiKey: config.geminiApiKey!, model: config.geminiModel! })
}

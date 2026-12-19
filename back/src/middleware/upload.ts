import multer from 'multer'
import { HttpError } from '../lib/httpError.js'

// 분석용 사진 업로드: 메모리에만 받는다 (디스크·Storage에 남기지 않음).
export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const MAX_OWNED = 3

export const analyzeUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 1 + MAX_OWNED,
    fields: 10,
    fieldSize: 10 * 1024,
    parts: 20,
  },
}).fields([
  { name: 'target', maxCount: 1 },
  { name: 'owned', maxCount: MAX_OWNED },
])

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp'

/** 파일 내용(매직 바이트)으로 형식을 판별한다. 확장자·Content-Type은 믿지 않는다. */
export function detectImageMime(buf: Buffer): ImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

export interface UploadedImage {
  role: 'target' | 'owned'
  buffer: Buffer
  mimeType: ImageMime
  originalName: string
}

type FilesMap = Record<string, Express.Multer.File[]> | undefined

/** 장 수와 형식을 검사해 [사고 싶은 옷, 가진 옷 1~3] 순서의 배열로 돌려준다. */
export function collectAnalyzeImages(files: FilesMap): UploadedImage[] {
  const target = files?.target ?? []
  const owned = files?.owned ?? []
  if (target.length !== 1) throw new HttpError(400, '사고 싶은 옷 사진 1장을 올려 주세요.')
  if (owned.length < 1 || owned.length > MAX_OWNED) throw new HttpError(400, '가진 옷 사진을 1~3장 올려 주세요.')

  return [...target, ...owned].map((f, i) => {
    const mimeType = detectImageMime(f.buffer)
    if (!mimeType) throw new HttpError(400, 'JPG · PNG · WEBP 사진만 올릴 수 있습니다.')
    return {
      role: i === 0 ? 'target' : 'owned',
      buffer: f.buffer,
      mimeType,
      originalName: (f.originalname ?? '').slice(0, 200),
    }
  })
}

// 저장용 업로드: 분석과 같은 사진 필드(target, owned) + 결과 JSON 문자열(result) 하나.
// 결과 JSON은 글자 수 제한(7.1 스키마) 기준으로 넉넉히 64KB까지만 받는다.
export const MAX_RESULT_FIELD_BYTES = 64 * 1024

export const savedUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 1 + MAX_OWNED,
    fields: 1,
    fieldSize: MAX_RESULT_FIELD_BYTES,
    parts: 1 + MAX_OWNED + 1,
  },
}).fields([
  { name: 'target', maxCount: 1 },
  { name: 'owned', maxCount: MAX_OWNED },
])

export const EXT_BY_MIME: Record<ImageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

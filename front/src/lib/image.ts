// 업로드 전 사진 준비: 형식 · 용량 사전 검사 → 긴 변 1024px JPEG로 축소 (기술명세서 8.1)

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_SIDE = 1024
const MAX_SOURCE_BYTES = 30 * 1024 * 1024 // 축소 전 원본 상한 (너무 큰 파일은 읽지 않음)
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 // 서버 제한과 같음
export const ACCEPT = ALLOWED_TYPES.join(',')

export class ImageError extends Error {}

export interface PreparedImage {
  blob: Blob
  name: string
}

/** 파일 이름에서 위험한 글자를 빼고 .jpg로 바꾼다. (mock AI는 이름에 fail이 있으면 인식 실패로 판정) */
function safeName(original: string): string {
  const base = original.replace(/\.[^.]*$/, '').replace(/[^\w가-힣-]+/g, '_').slice(0, 50)
  return `${base || 'photo'}.jpg`
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  const isHeic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
  if (isHeic) throw new ImageError('HEIC 사진은 올릴 수 없어요. JPG로 바꿔서 올려 주세요.')
  if (file.type && !ALLOWED_TYPES.includes(file.type)) {
    throw new ImageError('JPG · PNG · WEBP 사진만 올릴 수 있어요.')
  }
  if (file.size > MAX_SOURCE_BYTES) throw new ImageError('사진 용량이 너무 커요. 30MB 이하 사진을 골라 주세요.')

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new ImageError('사진을 읽을 수 없어요. JPG · PNG · WEBP 사진인지 확인해 주세요.')
  }

  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new ImageError('사진을 처리할 수 없어요.')
    ctx.fillStyle = '#fff' // PNG 투명 배경 → 흰색
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) throw new ImageError('사진을 처리할 수 없어요.')
    if (blob.size > MAX_UPLOAD_BYTES) throw new ImageError('사진 용량이 너무 커요. 다른 사진을 골라 주세요.')
    return { blob, name: safeName(file.name) }
  } finally {
    bitmap.close()
  }
}

/** 파일 선택 창을 연다. camera=true면 휴대폰에서 카메라로 바로 찍는다. 취소하면 빈 배열. */
export function pickFiles(options: { camera?: boolean; multiple?: boolean } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = ACCEPT
    if (options.camera) input.setAttribute('capture', 'environment')
    input.multiple = !!options.multiple
    input.hidden = true
    input.dataset.picker = options.camera ? 'camera' : 'gallery'
    // 페이지에 붙여 둔다 (떼어 둔 input은 iOS Safari에서 change가 안 오는 경우가 있음)
    document.querySelectorAll('input[data-picker]').forEach((el) => el.remove())
    document.body.appendChild(input)
    const done = (files: File[]) => {
      input.remove()
      resolve(files)
    }
    input.addEventListener('change', () => done(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => done([]), { once: true })
    input.click()
  })
}

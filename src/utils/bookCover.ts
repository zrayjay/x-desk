import { unzipSync, strFromU8 } from 'fflate'

const CLOTH = ['#6e3b34', '#2f4a3c', '#243652', '#5c3d2e', '#3e3456', '#1f3d4d', '#6a4a28', '#4a2c3a']

export function clothColor(title: string) {
  const sum = [...title].reduce((n, ch) => n + ch.charCodeAt(0), 0)
  return CLOTH[sum % CLOTH.length]
}

export async function extractCover(format: string, bytes: Uint8Array): Promise<string | null> {
  const kind = format.toLowerCase()
  try {
    if (kind === 'epub') return epubCover(bytes)
    if (kind === 'pdf') return pdfCover(bytes)
    if (kind === 'fb2') return fb2Cover(bytes)
    if (kind === 'docx') return docxCover(bytes)
    if (kind === 'mobi' || kind === 'azw' || kind === 'azw3') return mobiCover(bytes)
  } catch {
    return null
  }
  return null
}

function epubCover(bytes: Uint8Array): string | null {
  const files = unzipSync(bytes)
  const lookup = new Map<string, Uint8Array>()
  for (const [name, file] of Object.entries(files)) lookup.set(name.replace(/^\/+/, ''), file)
  const container = lookup.get('META-INF/container.xml')
  if (!container) return namedCover(lookup)
  const opfPath = attr(strFromU8(container), 'full-path')
  const opfBytes = opfPath ? lookup.get(opfPath) : undefined
  if (!opfBytes) return namedCover(lookup)
  const opf = strFromU8(opfBytes)
  const opfDir = opfPath!.includes('/') ? opfPath!.slice(0, opfPath!.lastIndexOf('/')) : ''
  const items = [...opf.matchAll(/<item\b([^>]*)\/?>/gi)].map((match) => match[1])
  const byId = new Map<string, string>()
  let href = ''
  for (const raw of items) {
    const id = attr(raw, 'id')
    const path = attr(raw, 'href')
    if (id && path) byId.set(id, decodeURIComponent(path))
    if ((attr(raw, 'properties') ?? '').split(/\s+/).includes('cover-image') && path) href = decodeURIComponent(path)
  }
  if (!href) {
    const coverId = opf.match(/<meta[^>]*name="cover"[^>]*content="([^"]+)"/i)?.[1]
      ?? opf.match(/<meta[^>]*content="([^"]+)"[^>]*name="cover"/i)?.[1]
    if (coverId) href = byId.get(coverId) ?? ''
  }
  if (!href) {
    const guide = opf.match(/<reference[^>]*type="cover"[^>]*href="([^"]+)"/i)?.[1]
    if (guide) {
      const page = lookup.get(join(opfDir, decodeURIComponent(guide.split('#')[0])))
      const img = page ? strFromU8(page).match(/<img[^>]*src="([^"]+)"/i)?.[1] : ''
      if (img) href = join(dirname(guide), decodeURIComponent(img))
    }
  }
  const file = href ? lookup.get(join(opfDir, href)) : undefined
  if (file) return dataUrl(file, href)
  return namedCover(lookup)
}

function namedCover(files: Map<string, Uint8Array>) {
  const key = [...files.keys()].find((name) => /(^|\/)cover\.(jpe?g|png|webp|gif)$/i.test(name))
  return key ? dataUrl(files.get(key)!, key) : null
}

async function pdfCover(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const doc = await pdfjs.getDocument({ data: bytes }).promise
  const page = await doc.getPage(1)
  const viewport = page.getViewport({ scale: 0.7 })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvas, viewport }).promise
  return canvas.toDataURL('image/jpeg', 0.82)
}

function fb2Cover(bytes: Uint8Array) {
  const xml = new TextDecoder('utf-8').decode(bytes)
  const id = xml.match(/<coverpage>[\s\S]*?(?:l:href|xlink:href)="#([^"]+)"/i)?.[1]
  if (!id) return null
  const binary = xml.match(new RegExp(`<binary[^>]*id="${id}"[^>]*>([\\s\\S]*?)</binary>`, 'i'))
  const contentType = xml.match(new RegExp(`<binary[^>]*id="${id}"[^>]*content-type="([^"]+)"`, 'i'))?.[1] ?? 'image/jpeg'
  const data = binary?.[1]?.replace(/\s+/g, '')
  return data ? `data:${contentType};base64,${data}` : null
}

function docxCover(bytes: Uint8Array) {
  const files = unzipSync(bytes)
  const key = Object.keys(files).find((name) => /^word\/media\/.+\.(jpe?g|png|webp|gif)$/i.test(name))
  return key ? dataUrl(files[key], key) : null
}

function mobiCover(bytes: Uint8Array) {
  if (bytes.length < 100) return null
  const count = u16(bytes, 76)
  const offsets: number[] = []
  for (let i = 0; i < count && 78 + i * 8 + 4 <= bytes.length; i++) offsets.push(u32(bytes, 78 + i * 8))
  offsets.push(bytes.length)
  if (offsets.length < 2) return null
  const header = bytes.subarray(offsets[0], offsets[1])
  if (strFromU8(header.subarray(16, 20)) !== 'MOBI') return null
  const headerLen = u32(header, 20)
  const exthAt = 16 + headerLen
  if (exthAt + 12 > header.length || strFromU8(header.subarray(exthAt, exthAt + 4)) !== 'EXTH') return null
  const records = u32(header, exthAt + 8)
  let cursor = exthAt + 12
  let coverIndex = -1
  for (let i = 0; i < records && cursor + 8 <= header.length; i++) {
    const type = u32(header, cursor)
    const len = u32(header, cursor + 4)
    if (type === 201 && cursor + 12 <= header.length) coverIndex = u32(header, cursor + 8)
    if (len < 8) break
    cursor += len
  }
  if (coverIndex < 1 || coverIndex + 1 >= offsets.length) return null
  const image = bytes.subarray(offsets[coverIndex], offsets[coverIndex + 1])
  return dataUrl(image, image[0] === 0x89 ? 'cover.png' : 'cover.jpg')
}

function dataUrl(bytes: Uint8Array, name: string) {
  const mime = name.toLowerCase().endsWith('.png') ? 'image/png' : name.toLowerCase().endsWith('.gif') ? 'image/gif' : name.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg'
  let raw = ''
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${mime};base64,${btoa(raw)}`
}

function attr(source: string, name: string) {
  return source.match(new RegExp(`${name}="([^"]+)"`, 'i'))?.[1] ?? ''
}

function join(base: string, href: string) {
  const stack = base.split('/').filter(Boolean)
  for (const part of href.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  return stack.join('/')
}

function dirname(path: string) {
  const clean = path.split('#')[0]
  const index = clean.lastIndexOf('/')
  return index < 0 ? '' : clean.slice(0, index)
}

function u16(bytes: Uint8Array, offset: number) {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function u32(bytes: Uint8Array, offset: number) {
  return (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0
}

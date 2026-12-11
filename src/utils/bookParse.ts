import { unzipSync, strFromU8 } from 'fflate'
import DOMPurify from 'dompurify'

export interface TocItem {
  label: string
  anchor: string
  depth: number
}

export interface ParsedBook {
  html: string
  toc: TocItem[]
  startAnchor: string
}

const SKIP = new Set(['封面', '封底', '书名页', '版权页', '目录', '扉页'])

export async function parseBookFile(format: string, bytes: Uint8Array): Promise<ParsedBook> {
  const kind = format.toLowerCase()
  if (kind === 'epub') return parseEpub(bytes)
  if (kind === 'docx') return parseDocx(bytes)
  if (kind === 'fb2') return parseFb2(decodeText(bytes))
  if (kind === 'mobi' || kind === 'azw' || kind === 'azw3') return parseMobi(bytes)
  if (kind === 'html' || kind === 'htm') return htmlBook(decodeText(bytes))
  return textBook(decodeText(bytes))
}

function clean(html: string) {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })
}

function textBook(source: string): ParsedBook {
  const blocks = source.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const html = blocks
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('')
  return { html: clean(html), toc: [], startAnchor: '' }
}

function htmlBook(source: string): ParsedBook {
  return { html: clean(source), toc: [], startAnchor: '' }
}

function decodeText(bytes: Uint8Array) {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  const bad = (utf8.match(/\uFFFD/g) ?? []).length
  if (bad > 4) {
    try {
      return new TextDecoder('gbk').decode(bytes)
    } catch {
      return utf8
    }
  }
  return utf8
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function parseDocx(bytes: Uint8Array): ParsedBook {
  const files = unzipSync(bytes)
  const xml = files['word/document.xml']
  if (!xml) throw new Error('这不是可读取的 docx')
  const doc = new DOMParser().parseFromString(strFromU8(xml), 'application/xml')
  const paragraphs = [...doc.getElementsByTagName('*')].filter((node) => node.localName === 'p')
  const html = paragraphs
    .map((para) => {
      const text = [...para.getElementsByTagName('*')]
        .filter((node) => node.localName === 't')
        .map((node) => node.textContent ?? '')
        .join('')
      return text.trim() ? `<p>${escapeHtml(text)}</p>` : ''
    })
    .join('')
  return { html: clean(html || '<p>这份文档没有正文。</p>'), toc: [], startAnchor: '' }
}

function parseFb2(source: string): ParsedBook {
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  const sections = [...doc.getElementsByTagName('section')]
  const toc: TocItem[] = []
  const parts = sections.map((section, index) => {
    const title = section.querySelector('title')?.textContent?.trim() || `第 ${index + 1} 节`
    const anchor = `sec-${index + 1}`
    if (!SKIP.has(title)) toc.push({ label: title, anchor, depth: 0 })
    const body = [...section.children]
      .filter((node) => node.tagName.toLowerCase() === 'p')
      .map((node) => `<p>${escapeHtml(node.textContent ?? '')}</p>`)
      .join('')
    return `<section id="${anchor}"><h2>${escapeHtml(title)}</h2>${body}</section>`
  })
  const html = parts.join('') || `<p>${escapeHtml(doc.body?.textContent ?? '')}</p>`
  return { html: clean(html), toc, startAnchor: toc[0]?.anchor ?? '' }
}

interface TocNode {
  label: string
  anchor: string
  children: TocNode[]
}

function parseEpub(bytes: Uint8Array): ParsedBook {
  const lookup = new Map<string, Uint8Array>()
  for (const [name, file] of Object.entries(unzipSync(bytes))) lookup.set(name.replace(/^\/+/, ''), file)
  const container = lookup.get('META-INF/container.xml')
  if (!container) throw new Error('这本书缺少目录信息')
  const containerDoc = new DOMParser().parseFromString(strFromU8(container), 'application/xml')
  const rootfile = [...containerDoc.getElementsByTagName('*')].find((node) => localName(node.tagName) === 'rootfile')
  const opfPath = rootfile?.getAttribute('full-path') ?? ''
  const opfBytes = lookup.get(opfPath)
  if (!opfBytes) throw new Error('这本书缺少清单')
  const opfDir = dirname(opfPath)
  const opf = new DOMParser().parseFromString(strFromU8(opfBytes), 'application/xml')
  const manifest = new Map<string, string>()
  let ncxPath = ''
  let navPath = ''
  const spine: string[] = []
  for (const node of opf.getElementsByTagName('*')) {
    const name = localName(node.tagName)
    if (name === 'item') {
      const href = decodeURIComponent(node.getAttribute('href') ?? '')
      const full = joinPath(opfDir, href)
      manifest.set(node.getAttribute('id') ?? '', full)
      const media = node.getAttribute('media-type') ?? ''
      const props = node.getAttribute('properties') ?? ''
      if (media === 'application/x-dtbncx+xml') ncxPath = full
      if (props.split(/\s+/).includes('nav')) navPath = full
    } else if (name === 'itemref') {
      const full = manifest.get(node.getAttribute('idref') ?? '')
      if (full) spine.push(full)
    }
  }
  const kept = new Map<string, string>()
  for (const full of spine) {
    const raw = lookup.get(full)
    if (!raw) continue
    const plain = strFromU8(raw).replace(/<[^>]+>/g, '')
    if (isFrontMatter(plain)) continue
    kept.set(full, basename(full))
  }
  const chapters: string[] = []
  for (const [full, key] of kept) {
    chapters.push(`<section class="chapter" id="s-${key}">${renderChapter(strFromU8(lookup.get(full)!), full, key, kept, lookup)}</section>`)
  }
  const tree = ncxPath && lookup.has(ncxPath)
    ? readNcx(strFromU8(lookup.get(ncxPath)!), dirname(ncxPath), kept)
    : navPath && lookup.has(navPath)
      ? readNav(strFromU8(lookup.get(navPath)!), dirname(navPath), kept)
      : headingToc(chapters.join(''), kept)
  const toc = flattenToc(tree)
  const start = toc.find((item) => item.label.includes('第一章')) ?? toc[0]
  return {
    html: clean(chapters.join('') || '<p>这本 epub 没有可显示的正文。</p>'),
    toc,
    startAnchor: start?.anchor ?? '',
  }
}

function flattenToc(nodes: TocNode[], depth = 0, out: TocItem[] = []) {
  for (const node of nodes) {
    if (node.label && !SKIP.has(node.label)) out.push({ label: node.label, anchor: node.anchor, depth })
    flattenToc(node.children, depth + 1, out)
  }
  return out
}

function readNcx(xml: string, ncxDir: string, kept: Map<string, string>): TocNode[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const convert = (node: Element): TocNode[] => {
    let label = ''
    let src = ''
    const children: Element[] = []
    for (const child of node.children) {
      const name = localName(child.tagName)
      if (name === 'navLabel') label = cleanLabel(child.textContent ?? '')
      else if (name === 'content') src = child.getAttribute('src') ?? ''
      else if (name === 'navPoint') children.push(child)
    }
    const nested = children.flatMap(convert)
    const [path, frag] = src.split('#')
    const full = path ? joinPath(ncxDir, decodeURIComponent(path)) : ''
    const key = kept.get(full)
    if (!key) return nested
    return [{ label: label || '未命名', anchor: frag ? `s-${key}-${frag}` : `s-${key}`, children: nested }]
  }
  return [...doc.getElementsByTagName('*')]
    .filter((node) => localName(node.tagName) === 'navPoint' && node.parentElement && localName(node.parentElement.tagName) === 'navMap')
    .flatMap(convert)
}

function readNav(xml: string, navDir: string, kept: Map<string, string>): TocNode[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml')
  const nav = [...doc.getElementsByTagName('*')].find((node) => localName(node.tagName) === 'nav' && (node.getAttribute('epub:type') === 'toc' || node.getAttribute('role') === 'doc-toc')) ?? doc.querySelector('nav')
  if (!nav) return []
  const convert = (list: Element): TocNode[] =>
    [...list.children]
      .filter((node) => localName(node.tagName) === 'li')
      .map((item) => {
        const link = [...item.children].find((node) => localName(node.tagName) === 'a')
        const nested = [...item.children].find((node) => localName(node.tagName) === 'ol')
        const href = link?.getAttribute('href') ?? ''
        const [path, frag] = href.split('#')
        const full = path ? joinPath(navDir, decodeURIComponent(path)) : ''
        const key = kept.get(full)
        return {
          label: cleanLabel(link?.textContent ?? ''),
          anchor: key ? (frag ? `s-${key}-${frag}` : `s-${key}`) : '',
          children: nested ? convert(nested) : [],
        }
      })
      .filter((node) => node.label)
  const list = [...nav.children].find((node) => localName(node.tagName) === 'ol')
  return list ? convert(list) : []
}

function headingToc(html: string, kept: Map<string, string>): TocNode[] {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
  return [...doc.querySelectorAll('h1,h2,h3')].map((node) => ({
    label: cleanLabel(node.textContent ?? ''),
    anchor: node.id || [...kept.values()][0] ? `s-${[...kept.values()][0]}` : '',
    children: [],
  })).filter((node) => node.label)
}

function renderChapter(html: string, chapterPath: string, key: string, kept: Map<string, string>, files: Map<string, Uint8Array>) {
  const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml')
  const body = doc.body ?? doc.documentElement
  const base = dirname(chapterPath)
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? '')
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const el = node as Element
    const tag = localName(el.tagName).toLowerCase()
    if (['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta'].includes(tag)) return ''
    const attrs: string[] = []
    const id = el.getAttribute('id')
    if (id) attrs.push(`id="s-${key}-${escapeAttr(id)}"`)
    if (tag === 'img') {
      const src = el.getAttribute('src')
      if (src && !src.includes('://')) {
        const target = joinPath(base, decodeURIComponent(src.split('?')[0] ?? ''))
        const bytes = files.get(target)
        if (bytes) attrs.push(`src="${bytesToDataUrl(bytes, mimeOf(target))}"`)
      }
      attrs.push(`alt="${escapeAttr(el.getAttribute('alt') ?? '')}"`)
      return `<img ${attrs.join(' ')}>`
    }
    if (tag === 'a') {
      const href = rewriteHref(el.getAttribute('href') ?? '', base, key, kept)
      if (href) attrs.push(`href="${escapeAttr(href)}"`)
    }
    const inner = [...el.childNodes].map(walk).join('')
    if (tag === 'br' || tag === 'hr') return `<${tag}>`
    return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${inner}</${tag}>`
  }
  return [...body.childNodes].map(walk).join('')
}

function rewriteHref(href: string, base: string, key: string, kept: Map<string, string>) {
  const value = href.trim()
  if (!value || value.startsWith('javascript:') || value.includes('://')) return ''
  const [path, frag] = value.split('#')
  if (!path) return frag ? `#s-${key}-${frag}` : `#s-${key}`
  const target = joinPath(base, decodeURIComponent(path.split('?')[0] ?? ''))
  const next = kept.get(target)
  if (!next) return ''
  return frag ? `#s-${next}-${frag}` : `#s-${next}`
}

function localName(tag: string) {
  const index = tag.lastIndexOf(':')
  return index >= 0 ? tag.slice(index + 1) : tag
}

function basename(path: string) {
  return (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '')
}

function dirname(path: string) {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function cleanLabel(value: string) {
  return value.replace(/[\u3000\s]+/g, ' ').trim()
}

function escapeAttr(value: string) {
  return escapeHtml(value).replace(/"/g, '&quot;')
}

function bytesToDataUrl(bytes: Uint8Array, mime: string) {
  return `data:${mime};base64,${toBase64(bytes)}`
}

function mimeOf(path: string) {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return 'image/jpeg'
}

function isFrontMatter(text: string) {
  const sample = text.replace(/\s+/g, '').slice(0, 400)
  return /ISBN|中国版本图书馆|图书在版编目/.test(sample) && sample.length < 800
}

function parseMobi(bytes: Uint8Array): ParsedBook {
  const html = extractKindleHtml(bytes) || decodePalm(bytes)
  if (/<[a-z][\s\S]*>/i.test(html)) return htmlBook(html)
  return textBook(html)
}

function extractKindleHtml(bytes: Uint8Array) {
  const latin = new TextDecoder('latin1').decode(bytes)
  const start = latin.search(/<html[\s>]/i)
  const end = latin.toLowerCase().lastIndexOf('</html>')
  if (start < 0 || end < start) return ''
  return decodeText(bytes.slice(start, end + 7))
}

function decodePalm(bytes: Uint8Array) {
  if (bytes.length < 80) return ''
  const count = u16(bytes, 76)
  const offsets: number[] = []
  for (let i = 0; i < count; i++) offsets.push(u32(bytes, 78 + i * 8))
  offsets.push(bytes.length)
  if (offsets.length < 3) return ''
  const header = bytes.slice(offsets[0], offsets[1])
  const compression = u16(header, 0)
  const textRecords = u16(header, 8)
  let out = ''
  for (let i = 1; i <= textRecords && i < offsets.length - 1; i++) {
    const chunk = bytes.slice(offsets[i], offsets[i + 1])
    out += compression === 2 ? palmDoc(chunk) : new TextDecoder('latin1').decode(chunk)
  }
  return out.replace(/\0/g, '')
}

function palmDoc(bytes: Uint8Array) {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const code = bytes[i]
    i += 1
    if (code === 0) continue
    if (code <= 8) {
      out += new TextDecoder('latin1').decode(bytes.slice(i, i + code))
      i += code
    } else if (code <= 0x7f) {
      out += String.fromCharCode(code)
    } else if (code <= 0xbf) {
      const next = bytes[i] ?? 0
      i += 1
      const distance = (((code << 8) | next) >> 3) & 0x7ff
      const length = (next & 7) + 3
      if (distance === 0 || distance > out.length) continue
      const start = out.length - distance
      for (let n = 0; n < length; n++) out += out[start + (n % distance)]
    } else {
      out += ' ' + String.fromCharCode(code ^ 0x80)
    }
  }
  return out
}

function joinPath(base: string, href: string) {
  const stack = base.split('/').filter(Boolean)
  for (const part of href.split('/')) {
    if (part === '..') stack.pop()
    else if (part && part !== '.') stack.push(part)
  }
  return stack.join('/')
}

function toBase64(bytes: Uint8Array) {
  let raw = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    raw += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(raw)
}

function u16(bytes: Uint8Array, offset: number) {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function u32(bytes: Uint8Array, offset: number) {
  return (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0
}

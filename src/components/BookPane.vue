<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronRight, Library, Minus, PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-vue-next'
import type { BookItem } from '../api/tauri'
import { tauriApi } from '../api/tauri'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { parseBookFile, type ParsedBook, type TocItem } from '../utils/bookParse'

const props = defineProps<{ book: BookItem; file: string }>()
const emit = defineEmits<{ back: []; renamed: [title: string] }>()

const fault = shallowRef('')
const parsed = shallowRef<ParsedBook | null>(null)
const page = shallowRef(1)
const pageCount = shallowRef(0)
const title = shallowRef(props.book.title)
const folded = shallowRef<Record<string, boolean>>({})
const tocOpen = shallowRef(true)
const activeAnchor = shallowRef('')
const query = shallowRef('')
const hitIndex = shallowRef(0)
const pdfHits = shallowRef<number[]>([])
const fontSize = shallowRef(readFont())
const scroller = useTemplateRef<HTMLElement>('scroller')
const toc = useTemplateRef<HTMLElement>('toc')
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const pdfBox = useTemplateRef<HTMLElement>('pdfBox')
let pdfDoc: PDFDocumentProxy | null = null
let saveTimer = 0
let findTimer = 0
let resizeTimer = 0
let paintedWidth = 0
let pdfResize: ResizeObserver | null = null

const isPdf = props.book.format === 'pdf'

const outline = computed(() => {
  const toc = parsed.value?.toc ?? []
  let hideBelow = Infinity
  const rows: Array<{ item: TocItem; key: string; kids: boolean }> = []
  toc.forEach((item, index) => {
    if (item.depth > hideBelow) return
    hideBelow = Infinity
    const key = `${index}:${item.anchor}`
    const kids = !!toc[index + 1] && toc[index + 1].depth > item.depth
    rows.push({ item, key, kids })
    if (kids && folded.value[key]) hideBelow = item.depth
  })
  return rows
})

const activeKey = computed(() => {
  const items = parsed.value?.toc ?? []
  const index = items.findIndex((item) => item.anchor === activeAnchor.value)
  if (index < 0) return ''
  let chosen = index
  for (let i = index - 1; i >= 0; i--) {
    if (items[i].depth >= items[chosen].depth) continue
    const key = `${i}:${items[i].anchor}`
    const kids = !!items[i + 1] && items[i + 1].depth > items[i].depth
    if (kids && folded.value[key]) chosen = i
    if (items[i].depth === 0) break
  }
  return `${chosen}:${items[chosen].anchor}`
})

onMounted(load)
onBeforeUnmount(() => {
  window.clearTimeout(saveTimer)
  window.clearTimeout(findTimer)
  window.clearTimeout(resizeTimer)
  pdfResize?.disconnect()
})

watch(fontSize, (size) => {
  localStorage.setItem('xhub-reader-font', String(size))
  if (isPdf && pdfDoc) void showPage(page.value)
})
watch(query, () => {
  window.clearTimeout(findTimer)
  findTimer = window.setTimeout(() => { void runFind(true) }, 200)
})

watch(() => props.file, load)
watch(activeKey, async () => {
  await nextTick()
  toc.value?.querySelector('.toc-label.active')?.scrollIntoView({ block: 'nearest' })
})

async function load() {
  fault.value = ''
  parsed.value = null
  try {
    const bytes = fromBase64(props.file)
    if (isPdf) {
      const pdfjs = await import('pdfjs-dist')
      const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      const loaded = await pdfjs.getDocument({ data: bytes }).promise
      pdfDoc = loaded
      pageCount.value = loaded.numPages
      const tocItems = await readPdfOutline(loaded)
      parsed.value = { html: '', toc: tocItems, startAnchor: tocItems[0]?.anchor ?? '' }
      folded.value = {}
      await nextTick()
      watchPdfWidth()
      const saved = Number(props.book.anchor.replace('p-', '')) || 1
      await showPage(Math.min(saved, loaded.numPages))
      return
    }
    parsed.value = await parseBookFile(props.book.format, bytes)
    folded.value = {}
    const anchor = props.book.anchor || parsed.value.startAnchor
    activeAnchor.value = anchor
    requestAnimationFrame(() => {
      const node = anchor ? document.getElementById(anchor) : null
      if (node) node.scrollIntoView()
      else if (scroller.value) scroller.value.scrollTop = props.book.offset
      const seen = currentTocAnchor()
      if (seen) activeAnchor.value = seen
    })
  } catch (err: unknown) {
    fault.value = err instanceof Error ? err.message : '这本书没有打开'
  }
}

function pdfCssWidth() {
  const box = pdfBox.value
  const inner = Math.max(360, (box?.clientWidth ?? 960) - 48)
  return Math.round(inner * (fontSize.value / 16))
}

function watchPdfWidth() {
  pdfResize?.disconnect()
  const box = pdfBox.value
  if (!box) return
  pdfResize = new ResizeObserver(() => {
    if (Math.abs(pdfCssWidth() - paintedWidth) < 8) return
    window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => { void showPage(page.value) }, 80)
  })
  pdfResize.observe(box)
}

async function showPage(next: number) {
  const doc = pdfDoc
  if (!doc || !canvas.value) return
  const clamped = Math.min(Math.max(1, next), doc.numPages)
  page.value = clamped
  const sheet = await doc.getPage(clamped)
  const natural = sheet.getViewport({ scale: 1 })
  const cssWidth = pdfCssWidth()
  const pixels = Math.min(window.devicePixelRatio || 1, 2)
  const viewport = sheet.getViewport({ scale: (cssWidth / natural.width) * pixels })
  const board = canvas.value
  board.width = Math.floor(viewport.width)
  board.height = Math.floor(viewport.height)
  board.style.width = `${cssWidth}px`
  board.style.height = `${Math.floor(viewport.height / pixels)}px`
  paintedWidth = cssWidth
  await sheet.render({ canvas: board, viewport }).promise
  syncPdfChapter(clamped)
  remember(`p-${clamped}`, 0)
}

function syncPdfChapter(current: number) {
  const items = parsed.value?.toc ?? []
  let chosen = ''
  for (const item of items) {
    const n = Number(item.anchor.slice(2))
    if (n && n <= current) chosen = item.anchor
  }
  if (chosen) activeAnchor.value = chosen
}

type PdfOutlineNode = {
  title: string
  dest: string | unknown[] | null
  items?: PdfOutlineNode[]
}

async function readPdfOutline(doc: PDFDocumentProxy) {
  const tree = (await doc.getOutline()) as PdfOutlineNode[] | null
  if (!tree?.length) return []
  return flattenPdfOutline(doc, tree, 0)
}

async function flattenPdfOutline(doc: PDFDocumentProxy, nodes: PdfOutlineNode[], depth: number) {
  const items: TocItem[] = []
  for (const node of nodes) {
    const kids = node.items?.length ? await flattenPdfOutline(doc, node.items, depth + 1) : []
    let pageNo = await outlinePage(doc, node.dest)
    if (!pageNo && kids[0]) pageNo = Number(kids[0].anchor.slice(2)) || null
    const label = node.title.replace(/\s+/g, ' ').trim()
    if (label && pageNo) items.push({ label, anchor: `p-${pageNo}`, depth })
    items.push(...kids)
  }
  return items
}

async function outlinePage(doc: PDFDocumentProxy, dest: string | unknown[] | null) {
  if (!dest) return null
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
  if (!Array.isArray(explicit) || explicit[0] == null) return null
  try {
    const index = await doc.getPageIndex(explicit[0] as never)
    return index + 1
  } catch {
    return null
  }
}

function onScroll() {
  const root = scroller.value
  if (!root || isPdf) return
  const anchor = currentTocAnchor()
  if (anchor) activeAnchor.value = anchor
  remember(anchor, root.scrollTop)
}

function currentTocAnchor() {
  const root = scroller.value
  const items = parsed.value?.toc ?? []
  if (!root || !items.length) return ''
  const edge = root.getBoundingClientRect().top + 32
  let current = ''
  for (const item of items) {
    const node = document.getElementById(item.anchor)
    if (!node) continue
    if (node.getBoundingClientRect().top <= edge) current = item.anchor
    else if (current) break
  }
  return current || items[0].anchor
}

function remember(anchor: string, offset: number) {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    void tauriApi.saveBookPlace(props.book.id, anchor, offset)
  }, 700)
}

async function commitTitle() {
  const next = title.value.trim()
  if (!next || next === props.book.title) return
  await tauriApi.renameBook(props.book.id, next)
  emit('renamed', next)
}

function jump(anchor: string) {
  activeAnchor.value = anchor
  if (isPdf && anchor.startsWith('p-')) {
    void showPage(Number(anchor.slice(2)) || 1)
    return
  }
  document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function toggleFold(key: string) {
  folded.value = { ...folded.value, [key]: !folded.value[key] }
}

function changeFont(delta: number) {
  fontSize.value = Math.min(28, Math.max(13, fontSize.value + delta))
}

function readFont() {
  const saved = Number(localStorage.getItem('xhub-reader-font'))
  return saved >= 13 && saved <= 28 ? saved : 16
}

async function runFind(reset: boolean) {
  const q = query.value.trim()
  if (isPdf) {
    await findPdf(q, reset)
    return
  }
  const root = scroller.value
  if (!root) return
  clearMarks(root)
  if (!q) {
    hitIndex.value = 0
    return
  }
  const marks = markText(root, q)
  if (!marks.length) {
    hitIndex.value = 0
    return
  }
  if (reset) hitIndex.value = 0
  else hitIndex.value = (hitIndex.value + marks.length) % marks.length
  showHit(marks, hitIndex.value)
}

function stepFind(dir: number) {
  if (isPdf) {
    const pages = pdfHits.value
    if (!pages.length) {
      void runFind(true)
      return
    }
    hitIndex.value = (hitIndex.value + dir + pages.length) % pages.length
    void showPage(pages[hitIndex.value] ?? pages[0])
    return
  }
  const marks = [...(scroller.value?.querySelectorAll('mark.find-hit') ?? [])]
  if (!marks.length) {
    void runFind(true)
    return
  }
  hitIndex.value = (hitIndex.value + dir + marks.length) % marks.length
  showHit(marks, hitIndex.value)
}

function showHit(marks: Element[], index: number) {
  marks.forEach((mark, i) => mark.classList.toggle('find-current', i === index))
  marks[index]?.scrollIntoView({ block: 'center' })
}

function clearMarks(root: HTMLElement) {
  root.querySelectorAll('mark.find-hit').forEach((mark) => {
    mark.replaceWith(document.createTextNode(mark.textContent ?? ''))
  })
  root.normalize()
}

function markText(root: HTMLElement, q: string) {
  const needle = q.toLowerCase()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let current = walker.nextNode()
  while (current) {
    nodes.push(current as Text)
    current = walker.nextNode()
  }
  const marks: HTMLElement[] = []
  for (const node of nodes) {
    const text = node.nodeValue ?? ''
    const lower = text.toLowerCase()
    if (!lower.includes(needle)) continue
    const frag = document.createDocumentFragment()
    let from = 0
    let at = lower.indexOf(needle, from)
    while (at >= 0) {
      if (at > from) frag.append(document.createTextNode(text.slice(from, at)))
      const mark = document.createElement('mark')
      mark.className = 'find-hit'
      mark.textContent = text.slice(at, at + q.length)
      frag.append(mark)
      marks.push(mark)
      from = at + q.length
      at = lower.indexOf(needle, from)
    }
    if (from < text.length) frag.append(document.createTextNode(text.slice(from)))
    node.replaceWith(frag)
  }
  return marks
}

async function findPdf(q: string, reset: boolean) {
  const doc = pdfDoc
  if (!doc || !q) {
    hitIndex.value = 0
    pdfHits.value = []
    return
  }
  const pages: number[] = []
  for (let n = 1; n <= doc.numPages; n += 1) {
    const sheet = await doc.getPage(n)
    const content = await sheet.getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('')
    if (text.toLowerCase().includes(q.toLowerCase())) pages.push(n)
  }
  pdfHits.value = pages
  if (!pages.length) {
    hitIndex.value = 0
    return
  }
  if (reset) hitIndex.value = 0
  await showPage(pages[hitIndex.value] ?? pages[0])
}

function fromBase64(value: string) {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
</script>

<template>
  <section class="pane">
    <header class="bar">
      <button type="button" class="icon" aria-label="返回书架" @click="emit('back')">
        <Library :size="18" :stroke-width="2" />
      </button>
      <ChevronRight class="crumb" :size="16" :stroke-width="2" aria-hidden="true" />
      <input v-model="title" class="name" aria-label="书名" @change="commitTitle" />
      <button v-if="parsed?.toc.length" type="button" class="icon" :aria-label="tocOpen ? '隐藏大纲' : '显示大纲'" :aria-expanded="tocOpen" @click="tocOpen = !tocOpen">
        <PanelLeftClose v-if="tocOpen" :size="18" :stroke-width="2" />
        <PanelLeftOpen v-else :size="18" :stroke-width="2" />
      </button>
      <label class="find">
        <Search :size="14" :stroke-width="2" aria-hidden="true" />
        <input v-model="query" type="search" placeholder="查找" @keydown.enter.exact.prevent="stepFind(1)" @keydown.enter.shift.prevent="stepFind(-1)" />
      </label>
      <div class="size" aria-label="字号">
        <button type="button" aria-label="减小字号" @click="changeFont(-1)"><Minus :size="14" /></button>
        <span>{{ fontSize }}</span>
        <button type="button" aria-label="增大字号" @click="changeFont(1)"><Plus :size="14" /></button>
      </div>
    </header>
    <p v-if="fault" class="fault">{{ fault }}</p>
    <div v-else class="split">
      <aside v-if="parsed?.toc.length" ref="toc" :class="{ off: !tocOpen }">
        <div class="toc-body">
          <div v-for="row in outline" :key="row.key" class="toc-row" :class="{ active: row.key === activeKey }" :style="{ paddingLeft: `${4 + row.item.depth * 14}px` }">
            <button v-if="row.kids" type="button" class="fold" :aria-label="folded[row.key] ? '展开' : '折叠'" @click="toggleFold(row.key)">
              <ChevronRight :size="14" :class="{ open: !folded[row.key] }" />
            </button>
            <span v-else class="fold-gap"></span>
            <button type="button" class="toc-label" :class="{ active: row.key === activeKey }" :aria-current="row.key === activeKey ? 'location' : undefined" @click="jump(row.item.anchor)">{{ row.item.label }}</button>
          </div>
        </div>
      </aside>
      <template v-if="isPdf">
        <div ref="pdfBox" class="pdf">
          <div class="pager">
            <button type="button" :disabled="page <= 1" @click="showPage(page - 1)">上一页</button>
            <span>{{ page }} / {{ pageCount }}</span>
            <button type="button" :disabled="page >= pageCount" @click="showPage(page + 1)">下一页</button>
          </div>
          <canvas ref="canvas"></canvas>
        </div>
      </template>
      <template v-else>
      <article ref="scroller" class="sheet" :style="{ fontSize: `${fontSize}px` }" @scroll="onScroll">
        <div v-if="parsed" v-html="parsed.html"></div>
      </article>
      </template>
    </div>
  </section>
</template>

<style scoped>
.pane { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.bar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; }
.icon, .size button, .fold, .toc-label, .pager button { border: 0; background: transparent; color: var(--text-2); cursor: pointer; }
.icon { width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; color: var(--text-1); }
.icon:hover, .toc-label:hover, .fold:hover { background: var(--brand-50, rgba(91, 91, 245, 0.12)); color: var(--brand-500); }
.crumb { color: var(--text-3); flex: none; }
.name { flex: 1; min-width: 80px; border: 0; background: transparent; color: var(--text-1); font-size: 15px; font-weight: 600; outline: none; }
.find { display: flex; align-items: center; gap: 6px; min-width: 160px; height: 32px; padding: 0 8px; border-radius: 8px; background: var(--bg-card); color: var(--text-3); }
.find input { width: 100%; border: 0; background: transparent; outline: none; color: var(--text-1); font-size: 13px; }
.size { display: flex; align-items: center; gap: 2px; }
.size span { min-width: 22px; text-align: center; font-size: 12px; color: var(--text-3); }
.fault { color: var(--c-red, #b42318); padding: 0 14px; }
.split { flex: 1; min-height: 0; display: flex; }
aside {
  flex: none;
  width: 260px;
  overflow: auto;
  border-right: 1px solid var(--border-soft, rgba(40, 35, 60, 0.12));
  transition: width 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease, border-color 220ms ease;
}
aside.off { width: 0; opacity: 0; overflow: hidden; border-right-color: transparent; pointer-events: none; }
.toc-body { width: 260px; padding: 8px; box-sizing: border-box; }
.toc-row { display: flex; align-items: flex-start; gap: 2px; }
.fold, .fold-gap { width: 22px; height: 22px; flex: none; display: grid; place-items: center; padding: 0; }
.fold :deep(svg) { transition: transform 150ms ease; }
.fold :deep(svg.open) { transform: rotate(90deg); }
.toc-label { flex: 1; text-align: left; padding: 4px 6px; border-radius: 8px; font-size: 13px; line-height: 1.45; }
.toc-label.active {
  background: var(--brand-50, rgba(91, 91, 245, 0.14));
  color: var(--brand-500);
  font-weight: 650;
  box-shadow: inset 3px 0 0 var(--brand-500);
}
.toc-row.active .fold { color: var(--brand-500); }
.sheet { overflow: auto; padding: 28px 12%; background: var(--bg-card); }
.sheet :deep(p) { margin: 0 0 0.9em; line-height: 1.75; font-size: 1em; }
.sheet :deep(h1), .sheet :deep(h2), .sheet :deep(h3) { font-size: 1.2em; margin: 1.4em 0 0.6em; }
.sheet :deep(mark.find-hit) { background: #fde68a; color: inherit; }
.sheet :deep(mark.find-current) { background: #f59e0b; }
.sheet :deep(img) { max-width: 100%; height: auto; }
.pdf { flex: 1; min-width: 0; overflow: auto; display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 8px 24px 28px; }
.pager { position: sticky; top: 0; z-index: 1; display: flex; gap: 12px; align-items: center; justify-content: center; width: 100%; padding: 8px 0; background: var(--bg, var(--bg-app, transparent)); }
canvas { background: white; box-shadow: var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.08)); }
@media (max-width: 860px) { .sheet { padding: 20px 16px; } }
@media (prefers-reduced-motion: reduce) { aside { transition: none; } }
</style>

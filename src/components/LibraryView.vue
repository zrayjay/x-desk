<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import BookPane from './BookPane.vue'
import { tauriApi, type BookItem } from '../api/tauri'
import { clothColor, extractCover } from '../utils/bookCover'

const books = shallowRef<BookItem[]>([])
const fault = shallowRef('')
const busy = shallowRef(false)
const current = shallowRef<BookItem | null>(null)
const file = shallowRef('')
const covers = shallowRef<Record<number, string>>({})

onMounted(refresh)

async function refresh() {
  try {
    books.value = await tauriApi.listBooks()
    void fillCovers(books.value)
  } catch (err: unknown) {
    fault.value = err instanceof Error ? err.message : '书架没有打开'
  }
}

async function importBooks() {
  const picked = await open({
    multiple: true,
    filters: [{ name: '书籍', extensions: ['epub', 'pdf', 'txt', 'md', 'markdown', 'fb2', 'docx', 'mobi', 'azw', 'azw3', 'html', 'htm'] }],
  })
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : []
  if (!paths.length) return
  busy.value = true
  fault.value = ''
  try {
    for (const path of paths) await tauriApi.importBook(path)
    await refresh()
  } catch (err: unknown) {
    fault.value = err instanceof Error ? err.message : '导入失败'
  } finally {
    busy.value = false
  }
}

async function openBook(book: BookItem) {
  fault.value = ''
  busy.value = true
  try {
    file.value = await tauriApi.bookFile(book.id)
    current.value = book
  } catch (err: unknown) {
    fault.value = err instanceof Error ? err.message : '这本书没有打开'
  } finally {
    busy.value = false
  }
}

async function remove(book: BookItem) {
  await tauriApi.deleteBook(book.id)
  await refresh()
}

function closeBook() {
  current.value = null
  file.value = ''
  void refresh()
}

async function fillCovers(list: BookItem[]) {
  for (const book of list) {
    if (covers.value[book.id]) continue
    try {
      const saved = await tauriApi.bookCover(book.id)
      if (saved.data) {
        covers.value = { ...covers.value, [book.id]: `data:${saved.mime || 'image/jpeg'};base64,${saved.data}` }
        continue
      }
      const packed = await tauriApi.bookFile(book.id)
      const url = await extractCover(book.format, fromBase64(packed))
      if (!url) continue
      covers.value = { ...covers.value, [book.id]: url }
      const parts = url.match(/^data:([^;]+);base64,(.+)$/)
      if (parts) await tauriApi.saveBookCover(book.id, parts[1], parts[2])
    } catch {
      continue
    }
  }
}

function fromBase64(value: string) {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

</script>

<template>
  <BookPane v-if="current && file" :book="current" :file="file" @back="closeBook" @renamed="current && (current = { ...current, title: $event })" />
  <section v-else class="shelf">
    <header>
      <div>
        <p class="kicker">读书</p>
        <h1>书架</h1>
      </div>
      <button type="button" :disabled="busy" @click="importBooks">{{ busy ? '正在导入' : '导入' }}</button>
    </header>
    <p v-if="fault" class="fault">{{ fault }}</p>
    <p v-else-if="books.length === 0" class="empty">还没有书。可以导入 epub、pdf、txt、markdown、fb2、docx、mobi、azw。</p>
    <ul class="plank">
      <li v-for="book in books" :key="book.id">
        <button type="button" class="book" :title="book.title" :aria-label="book.title" @click="openBook(book)">
          <span class="spine" :style="covers[book.id] ? undefined : { backgroundColor: clothColor(book.title) }"></span>
          <span class="board">
            <img v-if="covers[book.id]" :src="covers[book.id]" :alt="book.title" />
            <span v-else class="cloth" :style="{ background: clothColor(book.title) }">
              <strong>{{ book.title }}</strong>
              <em>{{ book.format }}</em>
            </span>
          </span>
          <span class="edges"></span>
        </button>
        <button type="button" class="drop" @click="remove(book)">删除</button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.shelf { height: 100%; overflow: auto; padding: 22px 24px 40px; }
header { display: flex; justify-content: space-between; align-items: flex-end; }
.kicker { margin: 0; color: var(--brand-500); font-size: 13px; font-weight: 600; }
h1 { margin: 4px 0 0; font-size: 22px; }
header button { height: 32px; border: 0; border-radius: 8px; background: var(--brand-500); color: white; padding: 0 14px; cursor: pointer; }
.fault { color: var(--c-red, #b42318); }
.empty { color: var(--text-2); }
.plank {
  list-style: none;
  margin: 36px 0 0;
  padding: 0 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 36px 28px;
}
li { position: relative; }
.book {
  display: flex;
  align-items: stretch;
  width: 156px;
  height: 220px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  filter: drop-shadow(3px 8px 4px rgba(40, 28, 16, 0.28));
}
.book:hover { transform: translateY(-8px); }
.spine {
  flex: none;
  width: 16px;
  border-radius: 2px 0 0 2px;
  background-color: #3a3128;
  background-image: linear-gradient(90deg, rgba(0, 0, 0, 0.45), rgba(255, 255, 255, 0.22) 46%, rgba(0, 0, 0, 0.28));
}
.board {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  background: #efe6d6;
}
.board img { width: 100%; height: 100%; object-fit: cover; object-position: center top; display: block; }
.cloth {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 8px;
  padding: 16px 12px;
  color: #f6efe4;
  text-align: left;
}
.cloth strong { font-size: 15px; line-height: 1.35; font-weight: 600; }
.cloth em { font-style: normal; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.8; }
.edges {
  flex: none;
  width: 9px;
  border-radius: 0 2px 2px 0;
  background:
    linear-gradient(90deg, rgba(0, 0, 0, 0.12), transparent 30%),
    repeating-linear-gradient(#f7f3ea 0 1px, #ddd4c2 1px 2px);
}
.drop {
  position: absolute;
  top: 8px;
  right: 14px;
  z-index: 1;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: rgba(20, 16, 12, 0.72);
  color: white;
  font-size: 12px;
  cursor: pointer;
  opacity: 0;
}
li:hover .drop, .drop:focus-visible { opacity: 1; }
</style>

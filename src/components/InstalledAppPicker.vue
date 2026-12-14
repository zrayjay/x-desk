<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { FolderOpen, Loader2, Search } from 'lucide-vue-next'
import { isTauri, type InstalledAppInfo } from '../api/tauri'
import { loadInstalledApps } from '../composables/useInstalledApps'
import { accentOf, iconSrc } from '../composables/useResourceIcon'

const props = defineProps<{
  selectedTarget: string
}>()

const emit = defineEmits<{
  (e: 'select', app: InstalledAppInfo): void
  (e: 'browse'): void
}>()

const apps = ref<InstalledAppInfo[]>([])
const listRef = ref<HTMLElement | null>(null)
const keyword = ref('')
const loading = ref(false)
const loadError = ref('')
const broken = ref(new Set<string>())

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return apps.value
  return apps.value.filter((app) => app.name.toLowerCase().includes(q))
})

function isSelected(app: InstalledAppInfo): boolean {
  const current = props.selectedTarget.trim().toLowerCase()
  return current !== '' && app.target.toLowerCase() === current
}

function letter(name: string): string {
  const ch = name.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}

function onIconError(target: string) {
  broken.value = new Set(broken.value).add(target)
}

watch(loading, (busy) => {
  if (busy) return
  void nextTick(() => {
    listRef.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  })
})

onMounted(() => {
  if (!isTauri()) return
  loading.value = true
  loadInstalledApps()
    .then((list) => {
      apps.value = list
    })
    .catch((e: unknown) => {
      loadError.value = e instanceof Error ? e.message : String(e)
    })
    .finally(() => {
      loading.value = false
    })
})
</script>

<template>
  <div class="app-picker">
    <div class="app-picker-search">
      <Search :size="14" :stroke-width="2" class="app-picker-search-icon" aria-hidden="true" />
      <input
        v-model="keyword"
        class="field-input app-picker-input"
        type="text"
        placeholder="搜索程序名称，如 微信、Chrome"
      />
    </div>

    <div v-if="loading" class="app-picker-state">
      <Loader2 :size="18" :stroke-width="1.8" class="app-picker-spin" />
      <span>正在读取本机已安装的程序…</span>
    </div>
    <p v-else-if="loadError" class="app-picker-state">没能读到已安装程序，可以用下面的按钮自己选一个文件。</p>
    <p v-else-if="filtered.length === 0" class="app-picker-state">
      {{ keyword.trim() ? '没有名称匹配的程序' : '没有从开始菜单读到程序' }}
    </p>
    <ul v-else ref="listRef" class="app-picker-list" role="listbox" aria-label="本机程序">
      <li v-for="app in filtered" :key="app.target">
        <button
          type="button"
          class="app-picker-row"
          :class="{ selected: isSelected(app) }"
          role="option"
          :aria-selected="isSelected(app)"
          @click="emit('select', app)"
        >
          <span
            class="app-picker-icon"
            :style="{ background: accentOf(app.name).soft, color: accentOf(app.name).text }"
          >
            <img
              v-if="app.icon && !broken.has(app.target)"
              class="app-picker-img"
              :src="iconSrc(app.icon)"
              alt=""
              @error="onIconError(app.target)"
            />
            <span v-else>{{ letter(app.name) }}</span>
          </span>
          <span class="app-picker-name">{{ app.name }}</span>
        </button>
      </li>
    </ul>

    <button type="button" class="app-picker-browse" @click="emit('browse')">
      <FolderOpen :size="14" :stroke-width="1.8" />
      列表里没有，从文件选择
    </button>
  </div>
</template>

<style scoped>
.app-picker-search {
  position: relative;
}
.app-picker-search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
  pointer-events: none;
}
.app-picker-input {
  padding-left: 32px;
}
.app-picker-state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 0;
  min-height: 72px;
  font-size: 0.75rem;
  color: var(--text-3);
}
.app-picker-spin {
  animation: app-picker-spin 0.8s linear infinite;
}
@keyframes app-picker-spin {
  to {
    transform: rotate(360deg);
  }
}
.app-picker-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 4px;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: var(--bg-card-soft);
}
.app-picker-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  border: none;
  background: transparent;
  border-radius: var(--radius-sm);
  padding: 6px 8px;
  text-align: left;
  cursor: pointer;
  color: var(--text-1);
}
.app-picker-row:hover {
  background: var(--bg-card);
}
.app-picker-row.selected {
  background: var(--brand-50);
  color: var(--brand-500);
}
.app-picker-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
  font-size: 0.75rem;
  font-weight: 600;
}
.app-picker-img {
  width: 28px;
  height: 28px;
  object-fit: contain;
}
.app-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
}
.app-picker-browse {
  margin-top: 8px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 0.75rem;
  color: var(--text-3);
  cursor: pointer;
}
.app-picker-browse:hover {
  color: var(--brand-500);
}
</style>

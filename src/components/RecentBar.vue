<script setup lang="ts">
import { computed, inject } from 'vue'
import { Flame, Globe } from 'lucide-vue-next'
import { useStore } from '../stores/workbench'
import type { Resource } from '../api/tauri'
import { iconSrc, accentOf, useResourceIcon } from '../composables/useResourceIcon'
import { isTargetMissingError } from '../utils/launchError'
import { recentResources } from '../utils/recentResources'

// 标题可由工作台自定义布局覆盖：title = 自定义文案，hideTitle = 关闭标题行
defineProps<{ title?: string; hideTitle?: boolean }>()

const emit = defineEmits<{ (e: 'goSuda'): void }>()

const store = useStore()
const showToast = inject<(msg: string, action?: { label: string; onClick: () => void }) => void>(
  'showToast',
  () => {},
)

const recent = computed<Resource[]>(() => recentResources(store.state.resources, Infinity))

// ---- 图标渲染（与 Suda 共用 useResourceIcon，保证一致） ----
const { onIconError, showImageIcon, showWebFallbackIcon, iconText, fileIconOf, accentFor } =
  useResourceIcon()

async function onOpen(r: Resource) {
  try {
    await store.launchResource(r.id)
  } catch (e) {
    if (isTargetMissingError(e)) {
      showToast(`找不到「${r.name}」对应的应用（可能已卸载或移动），可在速达页删除该条目`)
      return
    }
    showToast(`无法启动「${r.name}」：${String(e)}`)
  }
}
</script>

<template>
  <section class="card recent-bar" :aria-label="title ?? '最近使用'">
    <header v-if="!hideTitle" class="rb-header">
      <h3 class="rb-title">
        <Flame :size="14" :stroke-width="2" aria-hidden="true" />
        <span>{{ title ?? '最近使用' }}</span>
      </h3>
    </header>

    <div v-if="recent.length" class="rb-body">
      <div
        v-for="r in recent"
        :key="r.id"
        class="rb-card"
        role="button"
        tabindex="0"
        :title="`启动「${r.name}」`"
        @click="onOpen(r)"
        @keydown.enter="onOpen(r)"
        @keydown.space.prevent="onOpen(r)"
      >
        <span
          class="rb-icon"
          :style="showImageIcon(r) ? {} : { background: accentFor(r).soft }"
        >
          <img
            v-if="showImageIcon(r)"
            class="rb-img"
            :src="iconSrc(r.icon!)"
            alt=""
            @error="onIconError(r)"
          />
          <Globe
            v-else-if="showWebFallbackIcon(r)"
            :size="24"
            :stroke-width="1.7"
            :style="{ color: 'var(--c-green-ink)' }"
          />
          <component
            v-else-if="r.kind === 'file'"
            :is="fileIconOf(r)"
            :size="24"
            :stroke-width="1.7"
            :style="{ color: accentFor(r).strong }"
          />
          <span v-else :style="{ color: accentOf(r.name).text }">{{ iconText(r) }}</span>
        </span>
        <span class="rb-name">{{ r.name }}</span>
      </div>
    </div>

    <div v-else class="rb-empty">
      <p class="rb-empty-text">还没有速达</p>
      <button class="ghost-btn rb-empty-btn" type="button" @click="emit('goSuda')">
        去速达添加
      </button>
    </div>
  </section>
</template>

<style scoped>
.recent-bar {
  display: flex;
  flex-direction: column;
  padding: 12px;
  min-height: 0;
}
.rb-header {
  margin-bottom: 8px;
}
.rb-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text-1);
  letter-spacing: -0.01em;
  margin: 0;
}
.rb-title :deep(svg) {
  color: var(--brand-500);
}
.rb-body {
  flex: 1;
  min-height: 0;
  /* auto-fill 按 minmax 下限 72px 计列数，富余宽度经 1fr 均摊进每卡；
     超出卡片高度的换行后可滚动 */
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  grid-auto-rows: 80px;
  gap: 10px;
  /* 格子放不下时滚动兜底，而不是把换行后的图标静默裁掉 */
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: 2px;
}
.rb-card {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px 4px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background 0.15s, transform 0.15s;
}
.rb-card:hover {
  background: var(--bg-card-soft);
  transform: translateY(-1px);
}
.rb-icon {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 1.0625rem;
  font-weight: 700;
  flex-shrink: 0;
}
.rb-img {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  object-fit: contain;
}
.rb-name {
  max-width: 100%;
  font-size: 0.6875rem;
  font-weight: 500;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rb-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.rb-empty-text {
  margin: 0;
  font-size: 0.75rem;
  color: var(--text-3);
}
.rb-empty-btn {
  padding: 6px 14px;
}
</style>

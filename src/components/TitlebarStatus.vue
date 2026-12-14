<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
} from 'lucide-vue-next'
import { useStore } from '../stores/workbench'
import { describeWeather } from '../utils/weather'

defineProps<{
  /** 中间被扩展小部件占用时，改放到窗口按钮左侧 */
  aside?: boolean
}>()

const store = useStore()
const now = ref(new Date())
let timer: ReturnType<typeof setTimeout> | null = null

onMounted(() => {
  const tick = () => {
    now.value = new Date()
    timer = setTimeout(tick, 1005 - (Date.now() % 1000))
  }
  tick()
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const pad = (n: number) => String(n).padStart(2, '0')

const timeText = computed(() => {
  const d = now.value
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})

const dateText = computed(() => {
  const d = now.value
  return `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAYS[d.getDay()]}`
})

const weather = computed(() => store.state.weather)
const weatherDesc = computed(() =>
  weather.value ? describeWeather(weather.value.weather_code) : null,
)

const weatherIcon = computed(() => {
  switch (weatherDesc.value?.icon) {
    case 'sun':
      return Sun
    case 'cloud-sun':
      return CloudSun
    case 'cloud-fog':
      return CloudFog
    case 'cloud-drizzle':
      return CloudDrizzle
    case 'cloud-rain':
      return CloudRain
    case 'cloud-snow':
      return CloudSnow
    case 'cloud-lightning':
      return CloudLightning
    default:
      return Cloud
  }
})

const tempText = computed(() =>
  weather.value ? `${Math.round(weather.value.temperature)}°` : '',
)

const weatherTitle = computed(() => {
  if (!weather.value || !weatherDesc.value) return ''
  const city = weather.value.city ? ` · ${weather.value.city}` : ''
  return `${tempText.value} ${weatherDesc.value.label}${city}`
})
</script>

<template>
  <div class="tb-status" :class="{ aside }" :title="weatherTitle">
    <span class="tb-status-date">{{ dateText }}</span>
    <span class="tb-status-time">{{ timeText }}</span>
    <span v-if="weather && weatherDesc" class="tb-status-weather">
      <component :is="weatherIcon" :size="15" :stroke-width="1.8" aria-hidden="true" />
      <span>{{ tempText }}</span>
      <span class="tb-status-city">{{ weatherDesc.label }}<template v-if="weather.city"> · {{ weather.city }}</template></span>
    </span>
  </div>
</template>

<style scoped>
.tb-status {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(100% - 420px);
  color: var(--text-2);
  white-space: nowrap;
}
.tb-status.aside {
  left: auto;
  right: 320px;
  transform: translateY(-50%);
  max-width: 280px;
}
.tb-status-date {
  font-size: 0.75rem;
}
.tb-status-time {
  font-size: 0.9375rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  color: var(--text-1);
}
.tb-status-weather {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 0.75rem;
}
.tb-status-city {
  color: var(--text-3);
}
@media (max-width: 980px) {
  .tb-status-city {
    display: none;
  }
}
@media (max-width: 760px) {
  .tb-status-date {
    display: none;
  }
}
</style>

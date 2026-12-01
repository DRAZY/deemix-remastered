<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

// Shown before download on Deezer albums, playlists and tracks that have a 24-bit FLAC.
// With `total`, it reads e.g. "HI-RES 7/12" when only part of the release has it.
const props = defineProps<{ count?: number; total?: number; size?: 'sm' | 'md' }>()
const { t } = useI18n()

const LABEL = 'HI-RES' // i18n-exempt: format name, like FLAC
const partial = computed(() => props.total != null && props.count != null && props.count < props.total)
const tooltip = computed(() => partial.value
  ? t('hiRes.partialTooltip', { count: props.count, total: props.total })
  : t('hiRes.tooltip'))
</script>

<template>
  <span
    class="inline-flex items-center font-mono font-bold select-none align-middle border border-primary-500/50 text-primary-400 bg-primary-500/10"
    :class="size === 'md' ? 'text-[10px] tracking-[0.15em] px-1.5 py-0.5' : 'text-[8.5px] tracking-[0.1em] px-1 py-px'"
    v-tooltip="tooltip"
  >{{ LABEL }}<template v-if="partial">&nbsp;{{ count }}/{{ total }}</template></span>
</template>

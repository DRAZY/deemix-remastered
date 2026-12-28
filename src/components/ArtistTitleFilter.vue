<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const include = defineModel<string>('include', { required: true })
const exclude = defineModel<string>('exclude', { required: true })
</script>

<template>
  <div class="space-y-2">
    <div class="font-mono text-[9.5px] tracking-[0.2em] uppercase text-foreground-muted">{{ t('sync.albumTitleFilter') }}</div>
    <label class="block text-sm">
      {{ t('sync.albumTitleFilterInclude') }}
      <textarea v-model="include" rows="2" class="mt-1 w-full px-3 py-2 bg-background-main text-sm border border-white/[0.1] focus:border-primary-500/50 outline-none" />
    </label>
    <label class="block text-sm">
      {{ t('sync.albumTitleFilterExclude') }}
      <textarea v-model="exclude" rows="2" class="mt-1 w-full px-3 py-2 bg-background-main text-sm border border-white/[0.1] focus:border-primary-500/50 outline-none" />
    </label>
    <p class="text-xs text-foreground-muted">{{ t('sync.albumTitleFilterHelp') }}</p>
  </div>
</template>

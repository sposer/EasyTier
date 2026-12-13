<script setup lang="ts">
defineProps<{ disabled?: boolean }>()
const secure = defineModel<boolean>()
const { t } = useI18n()
const id = useId()
</script>

<template>
  <label :for="id" class="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer">
    {{ t('quick.secure') }}
    <ToggleSwitch v-model="secure" :input-id="id" :disabled="disabled" class="shrink-0" />
  </label>
</template>

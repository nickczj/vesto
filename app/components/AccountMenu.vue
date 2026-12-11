<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }">
    <UButton size="xs" color="neutral" variant="ghost" class="header-control" :loading="signingOut">
      Account <span class="button-caret" aria-hidden="true">▾</span>
    </UButton>
  </UDropdownMenu>
  <PasskeysDialog v-model:open="passkeysOpen" />
</template>

<script setup lang="ts">
import { loginLocation } from '~~/shared/utils/auth-policy'
import { toUserMessage } from '~/utils/errors'

const emit = defineEmits<{
  error: [message: string]
}>()

const { clear } = useUserSession()
const passkeysOpen = ref(false)
const signingOut = ref(false)

const items = [
  { label: 'Passkeys', onSelect: () => { passkeysOpen.value = true } },
  { label: 'Sign out', onSelect: () => { void signOut() } },
]

async function signOut() {
  if (signingOut.value) return
  signingOut.value = true

  try {
    await clear()
  }
  catch (error) {
    signingOut.value = false
    emit('error', `Sign-out failed. ${toUserMessage(error)}`)
    return
  }

  window.location.assign(loginLocation('/', 'signed-out'))
}
</script>

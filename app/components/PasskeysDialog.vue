<template>
  <FormDialog
    v-model:open="isOpen"
    title="Passkeys"
    description="The passkeys that can sign in to Vesto. Add one, or remove one you no longer use."
  >
    <div class="passkeys">
      <p v-if="loadError" class="form-error" role="alert">
        {{ loadError }}
      </p>
      <p v-else-if="!hasLoaded" class="muted passkeys-note">
        Loading passkeys…
      </p>
      <p v-else-if="items.length === 0" class="muted passkeys-note">
        No passkeys yet. Until you add one, sign in with the password.
      </p>
      <ul v-else class="passkey-list" aria-label="Registered passkeys">
        <li v-for="item in items" :key="item.id" class="passkey-item">
          <div class="passkey-copy">
            <span class="passkey-name">{{ item.name || DEFAULT_PASSKEY_NAME }}</span>
            <span class="passkey-meta muted">{{ describePasskey(item) }}</span>
          </div>
          <button
            type="button"
            class="mini-button danger"
            :disabled="removingId !== null"
            :aria-label="`Remove ${item.name || DEFAULT_PASSKEY_NAME}`"
            @click="remove(item)"
          >
            {{ removingId === item.id ? 'Removing…' : 'Remove' }}
          </button>
        </li>
      </ul>
      <p v-if="removeError" class="form-error" role="alert">
        {{ removeError }}
      </p>

      <form class="form-grid passkey-add" @submit.prevent="add">
        <label>
          <span>Name <span class="form-optional">optional</span></span>
          <input
            v-model="newName"
            class="bs-input"
            name="passkey-name"
            :maxlength="PASSKEY_NAME_MAX_LENGTH"
            placeholder="1Password"
            autocomplete="off"
          >
        </label>
        <p v-if="addError" class="form-error" role="alert">
          {{ addError }}
        </p>
        <p v-if="!isSupported" class="form-hint muted">
          This browser cannot create passkeys.
        </p>
        <p class="form-hint muted">
          Removing a passkey here stops it signing in; delete it from your password manager too.
          A device that is already signed in stays signed in until its session lapses.
        </p>
        <div class="form-actions">
          <button type="submit" class="primary-button" :disabled="adding || !isSupported">
            {{ adding ? 'Waiting for your passkey…' : 'Add a passkey' }}
          </button>
        </div>
      </form>
    </div>
  </FormDialog>
</template>

<script setup lang="ts">
import { DEFAULT_PASSKEY_NAME, type PasskeyListResponse, type PasskeySummary } from '~~/shared/types/passkeys'
import { AUTH_ENDPOINTS } from '~~/shared/utils/auth-policy'
import { PASSKEY_NAME_MAX_LENGTH } from '~~/shared/validation/schemas'
import { passkeyErrorMessage } from '~/utils/auth-errors'
import { toUserMessage } from '~/utils/errors'
import { formatHistoryDate, formatRecentTimestamp } from '~/utils/formatters'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const isOpen = computed({
  get: () => props.open,
  set: value => emit('update:open', value),
})

const { register, isSupported } = useWebAuthn({
  registerEndpoint: AUTH_ENDPOINTS.passkeyRegister,
})

const items = ref<PasskeySummary[]>([])
const hasLoaded = ref(false)
const loadError = ref<string | null>(null)
const removeError = ref<string | null>(null)
const addError = ref<string | null>(null)
const removingId = ref<number | null>(null)
const adding = ref(false)
const newName = ref('')

function describePasskey(item: PasskeySummary): string {
  const parts = [
    `Added ${formatHistoryDate(item.createdAt)}`,
    item.lastUsedAt ? `last used ${formatRecentTimestamp(item.lastUsedAt)}` : 'not used yet',
  ]
  if (item.backedUp) parts.push('synced')
  return parts.join(' · ')
}

async function load() {
  loadError.value = null
  try {
    const payload = await $fetch<PasskeyListResponse>('/api/passkeys')
    items.value = payload.items
    hasLoaded.value = true
  }
  catch (error) {
    loadError.value = `Passkeys could not be loaded. ${toUserMessage(error)}`
  }
}

watch(isOpen, (open) => {
  if (!open) return
  removeError.value = null
  addError.value = null
  void load()
}, { immediate: true })

async function add() {
  if (adding.value) return
  adding.value = true
  addError.value = null
  removeError.value = null

  try {
    const name = newName.value.trim()
    const verified = await register({
      userName: 'vesto',
      displayName: 'Vesto',
      ...(name ? { name } : {}),
    })
    if (!verified) throw new Error('The passkey was not verified.')
    newName.value = ''
    await load()
  }
  catch (error) {
    addError.value = passkeyErrorMessage(error, 'add')
  }
  finally {
    adding.value = false
  }
}

async function remove(item: PasskeySummary) {
  const label = item.name || DEFAULT_PASSKEY_NAME
  if (!window.confirm(`Remove the passkey "${label}"? It will no longer sign in to Vesto.`)) return

  removingId.value = item.id
  removeError.value = null
  try {
    await $fetch(`/api/passkeys/${item.id}`, { method: 'DELETE' })
    await load()
  }
  catch (error) {
    removeError.value = `The passkey could not be removed. ${toUserMessage(error)}`
  }
  finally {
    removingId.value = null
  }
}
</script>

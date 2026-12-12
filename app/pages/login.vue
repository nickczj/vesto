<template>
  <main class="login-shell">
    <section class="login-panel" aria-labelledby="login-title">
      <header class="login-header">
        <h1 id="login-title" class="page-title">
          Vesto <span class="title-divider" aria-hidden="true">·</span> Sign in
        </h1>
        <p v-if="notice" class="login-notice" role="status">
          {{ notice }}
        </p>
      </header>

      <div class="login-passkey">
        <button
          type="button"
          class="primary-button login-button"
          :disabled="!isSupported || busy !== null"
          @click="signInWithPasskey"
        >
          {{ busy === 'passkey' ? 'Waiting for your passkey…' : 'Sign in with passkey' }}
        </button>
        <p v-if="hydrated && !isSupported" class="form-hint muted">
          This browser cannot use passkeys. Sign in with the password instead.
        </p>
        <p v-if="passkeyError" class="form-error" role="alert">
          {{ passkeyError }}
        </p>
      </div>

      <p class="login-divider">
        <span>or use the password</span>
      </p>

      <!--
        `method="post"` keeps the password out of the address bar if the form is
        ever submitted before the page hydrates; the disabled button stops that
        in the first place.
      -->
      <form class="form-grid login-form" method="post" @submit.prevent="signInWithPassword">
        <label>
          Username
          <input
            v-model="username"
            class="bs-input"
            name="username"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
          >
        </label>
        <label>
          Password
          <input
            v-model="password"
            class="bs-input"
            type="password"
            name="password"
            autocomplete="current-password"
            required
          >
        </label>
        <p v-if="passwordError" class="form-error" role="alert">
          {{ passwordError }}
        </p>
        <button type="submit" class="mini-button login-button" :disabled="!hydrated || busy !== null">
          {{ busy === 'password' ? 'Signing in…' : 'Sign in with password' }}
        </button>
      </form>
    </section>
  </main>
</template>

<script setup lang="ts">
import { AUTH_ENDPOINTS, safeReturnPath } from '~~/shared/utils/auth-policy'
import { passkeyErrorMessage, passwordErrorMessage } from '~/utils/auth-errors'

useHead({ title: 'Vesto — Sign in' })

const NOTICES: Record<string, string> = {
  'expired': 'Your session has ended. Sign in again to continue.',
  'signed-out': 'You have signed out.',
}

const route = useRoute()
const { authenticate, isSupported } = useWebAuthn({
  authenticateEndpoint: AUTH_ENDPOINTS.passkeyAuthenticate,
})

const username = ref('')
const password = ref('')
const busy = ref<'passkey' | 'password' | null>(null)
const passkeyError = ref<string | null>(null)
const passwordError = ref<string | null>(null)
const hydrated = ref(false)

onMounted(() => {
  hydrated.value = true
})

const notice = computed(() => {
  const reason = route.query.reason
  return typeof reason === 'string' ? NOTICES[reason] ?? null : null
})

/** A full load, so the page comes back rendered with the new session. */
function returnToApp() {
  window.location.assign(safeReturnPath(route.query.redirect))
}

async function signInWithPasskey() {
  if (busy.value) return
  busy.value = 'passkey'
  passkeyError.value = null
  passwordError.value = null

  try {
    if (!await authenticate()) throw new Error('The passkey was not verified.')
    returnToApp()
  }
  catch (error) {
    passkeyError.value = passkeyErrorMessage(error, 'sign-in')
    busy.value = null
  }
}

async function signInWithPassword() {
  if (busy.value) return
  busy.value = 'password'
  passkeyError.value = null
  passwordError.value = null

  try {
    await $fetch(AUTH_ENDPOINTS.passwordLogin, {
      method: 'POST',
      body: { username: username.value, password: password.value },
    })
    password.value = ''
    returnToApp()
  }
  catch (error) {
    passwordError.value = passwordErrorMessage(error)
    busy.value = null
  }
}
</script>

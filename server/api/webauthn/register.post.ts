import { isoUint8Array } from '@simplewebauthn/server/helpers'
import { passkeyRegistrationUserSchema } from '~~/shared/validation/schemas'
import { insertPasskey, listStoredPasskeys } from '~~/server/services/passkey-repository'
import { readAuthSettings } from '~~/server/utils/auth-settings'
import { withPasskeyErrors } from '~~/server/utils/passkey-errors'
import { registrationChallenges, takeChallengeOrThrow } from '~~/server/utils/webauthn-challenges'

interface OwnerPasskeyUser {
  userName: string
  displayName: string
  /** The optional name for the list; not sent to the authenticator. */
  name: string | null
  [key: string]: unknown
}

/**
 * Every passkey belongs to the one owner, so the WebAuthn user handle is fixed.
 * A password manager then files each new passkey under the same account.
 */
const OWNER_USER_ID = isoUint8Array.fromUTF8String('vesto-owner')

/**
 * Adds a passkey. Needs a signed-in session: a Basic header proves the
 * password but is meant for scripts, not for adding a way to sign in.
 */
export default withPasskeyErrors(defineWebAuthnRegisterEventHandler<OwnerPasskeyUser>({
  storeChallenge(_event, challenge, attemptId) {
    registrationChallenges.store(attemptId, challenge)
  },

  getChallenge(_event, attemptId) {
    return takeChallengeOrThrow(registrationChallenges, attemptId)
  },

  async validateUser(userBody, event) {
    await requireUserSession(event, { message: 'Sign in before adding a passkey.' })

    const parsed = passkeyRegistrationUserSchema.safeParse(userBody)
    if (!parsed.success) {
      throw createError({
        statusCode: 400,
        message: parsed.error.issues.map(issue => issue.message).join('; '),
      })
    }

    return {
      userName: readAuthSettings().user,
      displayName: 'Vesto',
      name: parsed.data.name || null,
    }
  },

  getOptions() {
    return {
      userID: OWNER_USER_ID,
      attestationType: 'none',
      // Discoverable, so sign-in needs no username; verified with Touch ID,
      // Face ID or a PIN, so the passkey is more than possession of a device.
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    }
  },

  excludeCredentials() {
    return listStoredPasskeys().map(passkey => ({
      id: passkey.credentialId,
      transports: passkey.transports,
    }))
  },

  onSuccess(_event, { credential, registrationInfo, user }) {
    // The module does not require user verification, so check it here.
    if (!registrationInfo.userVerified) {
      throw createError({
        statusCode: 400,
        statusMessage: 'User not verified',
        message: 'The passkey was created without Touch ID, Face ID or a PIN, so it was not added.',
      })
    }

    insertPasskey({
      credentialId: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      backedUp: credential.backedUp,
      transports: credential.transports,
      aaguid: credential.aaguid ?? null,
      name: user.name,
      createdAt: new Date().toISOString(),
    })
  },
}), 'registration')

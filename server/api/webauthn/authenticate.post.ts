import { getPasskeyByCredentialId, recordPasskeyUse } from '~~/server/services/passkey-repository'
import { startOwnerSession } from '~~/server/utils/owner-session'
import { withPasskeyErrors } from '~~/server/utils/passkey-errors'
import { authenticationChallenges, takeChallengeOrThrow } from '~~/server/utils/webauthn-challenges'

/**
 * Signs in with a passkey. Public: it is the way in. No username is asked for;
 * the browser offers the discoverable passkeys it holds for this site.
 *
 * The expected origin is the request's own: the module reads it from the Host
 * header and `X-Forwarded-Proto`, which Traefik sets to `https`, so behind the
 * proxy it is https://finance.nickczj.com and locally http://localhost:<port>.
 */
export default withPasskeyErrors(defineWebAuthnAuthenticateEventHandler({
  storeChallenge(_event, challenge, attemptId) {
    authenticationChallenges.store(attemptId, challenge)
  },

  getChallenge(_event, attemptId) {
    return takeChallengeOrThrow(authenticationChallenges, attemptId)
  },

  getOptions() {
    return { userVerification: 'required' }
  },

  getCredential(_event, credentialId) {
    const passkey = getPasskeyByCredentialId(credentialId)
    if (!passkey) {
      throw createError({
        statusCode: 401,
        statusMessage: 'Unknown passkey',
        message: 'This passkey is not registered with Vesto. Sign in with the password, then add it under Account › Passkeys.',
      })
    }

    return {
      id: passkey.credentialId,
      publicKey: passkey.publicKey,
      counter: passkey.counter,
      backedUp: passkey.backedUp,
      transports: passkey.transports,
    }
  },

  async onSuccess(event, { credential, authenticationInfo }) {
    // The module does not require user verification, so check it here.
    if (!authenticationInfo.userVerified) {
      throw createError({
        statusCode: 401,
        statusMessage: 'User not verified',
        message: 'The passkey did not confirm it was you with Touch ID, Face ID or a PIN. Try again.',
      })
    }

    recordPasskeyUse(credential.id, {
      counter: authenticationInfo.newCounter,
      backedUp: authenticationInfo.credentialBackedUp,
      usedAt: new Date().toISOString(),
    })

    await startOwnerSession(event, 'passkey')
  },
}), 'sign-in')

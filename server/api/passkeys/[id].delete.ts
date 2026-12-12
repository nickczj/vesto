import { deletePasskey } from '~~/server/services/passkey-repository'
import { parseRouteId } from '~~/server/utils/http'

/**
 * Removes a passkey from Vesto. Sessions it already started stay valid until
 * they lapse; rotating NUXT_APP_SECRET signs every device out.
 */
export default defineEventHandler((event) => {
  const id = parseRouteId(event)

  if (!deletePasskey(id)) {
    throw createError({ statusCode: 404, message: 'passkey not found' })
  }

  return {
    ok: true,
    id,
  }
})

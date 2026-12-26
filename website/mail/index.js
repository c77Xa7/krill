// Sends a feature request on to the owner. A Worker of its own because Pages cannot send email; it has no public
// address, and only the website's functions/api/request.js calls it. The address is a secret. Set-up: ../README.md.
export default {
  async fetch(request, env) {
    const { subject, text } = await request.json()
    try {
      await env.EMAIL.send({ to: env.REQUESTS_TO, from: 'requests@krillfm.cc', subject, text })
      return new Response(null, { status: 204 })
    } catch (e) {
      console.error('mail', e.code ?? e.name)
      return new Response(null, { status: 502 })
    }
  },
}

/** The Worker the tests/workers tests run beside; they call the edge build themselves. */
export default { fetch: (): Response => new Response('gco-agent workers test host') };

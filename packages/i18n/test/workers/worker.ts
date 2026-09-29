/** The Worker the ./workers tests run beside; the tests call `catalogFor` with its `ASSETS` binding. */
export default { fetch: (): Response => new Response('gco-i18n workers test host') };

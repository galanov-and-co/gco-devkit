/**
 * Keep the staging host out of search indexes for responses the Worker renders.
 *
 * `public/_headers` marks every staging ASSET `noindex`, but Cloudflare does not
 * apply `_headers` to a response the Worker generates, so in SSR mode every page
 * would ship indexable. The release archive is built once and promoted to
 * production unchanged, so the build cannot know its environment: the request
 * host is the only signal, and it is the one `_headers` keys on too.
 */
export function withStagingNoindex(
  response: Response,
  requestUrl: URL,
  stagingSiteUrl: string | undefined,
): Response {
  if (!stagingSiteUrl) return response;
  let stagingHost: string;
  try {
    stagingHost = new URL(stagingSiteUrl).host;
  } catch {
    return response;
  }
  if (requestUrl.host !== stagingHost) return response;
  // A copy: a redirect's or a fetched response's headers are immutable.
  const marked = new Response(response.body, response);
  marked.headers.set('X-Robots-Tag', 'noindex');
  return marked;
}

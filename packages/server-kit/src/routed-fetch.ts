/** A public URL another server answers at, and the origin it is reached at from here. */
export interface InternalRoute {
  /** Its public URL, an origin: what browsers and manifests use. */
  publicUrl: string;
  /** The origin reaching it directly (`http://127.0.0.1:41234`, `http://core:4000`). */
  internalOrigin: string;
}

export interface RoutedFetchOptions {
  /** The routes in force, read at each request (apps come and go). */
  routes: () => readonly InternalRoute[];
  fetch?: typeof globalThis.fetch;
}

/**
 * A `fetch` reaching servers at their internal origin when one is known: the core and the apps
 * it runs reach each other on the loopback interface, where their public URLs may not even
 * resolve (a TLS proxy in front, a hairpin the host refuses). Only the origin changes: the path,
 * method, headers and body pass on as they are. Every other URL is fetched as is.
 */
export function createRoutedFetch({
  routes,
  fetch = globalThis.fetch,
}: RoutedFetchOptions): typeof globalThis.fetch {
  return (input, init) => {
    const request = new Request(input, init);
    const { origin } = new URL(request.url);
    const route = routes().find(({ publicUrl }) => new URL(publicUrl).origin === origin);
    let sent: Promise<Response>;
    if (!route) {
      sent = fetch(request);
    } else {
      const target = new URL(request.url);
      const internal = new URL(route.internalOrigin);
      target.protocol = internal.protocol;
      target.host = internal.host;
      sent = fetch(target, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: request.redirect,
        signal: request.signal,
        // A streamed body (an upload passing through) needs it in Node.
        ...(request.body ? { duplex: 'half' } : {}),
      } as RequestInit);
    }
    // A signal followed through `new Request` is held weakly: keep every link of the chain
    // reachable until the answer settles, or a garbage collection during the flight cuts it
    // and the caller's abort never cancels the fetch.
    return sent.finally(() => [input, init, request]);
  };
}

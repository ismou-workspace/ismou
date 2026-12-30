import { HTTPException } from 'hono/http-exception';

/** A server didn't do what was asked: its status, or `0` when it gave no answer. */
export class DavFailure extends Error {
  override readonly name = 'DavFailure';
  readonly status: number;

  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

export const isDavFailure = (error: unknown, status?: number): error is DavFailure =>
  error instanceof DavFailure && (status === undefined || error.status === status);

export const notFound = () => new HTTPException(404, { message: 'Not found.' });

/** The server refused the password: nothing is asked of it for a while. */
export const refused = (server: string) =>
  new HTTPException(409, { message: `Connect ${server} again: it refused the password.` });

/** The server's answer to a write, or to a read that must have one, in the platform's terms. */
export function failureResponse(error: unknown, server: string): unknown {
  if (!(error instanceof DavFailure)) return error;
  const to = (status: 403 | 404 | 409 | 413 | 423 | 502, message: string) =>
    new HTTPException(status, { message, cause: error });
  switch (error.status) {
    case 401:
      return refused(server);
    case 403:
      return to(403, `${server} doesn’t allow this.`);
    case 404:
      return to(404, 'Not found.');
    case 409:
      return to(409, `${server} can’t do this here.`);
    case 412:
      return to(409, `It changed on ${server} meanwhile. Open it again.`);
    case 423:
      return to(423, `It is locked on ${server}.`);
    case 507:
      return to(413, `There’s no room left on ${server}.`);
    default:
      return to(502, `${server} isn’t responding.`);
  }
}

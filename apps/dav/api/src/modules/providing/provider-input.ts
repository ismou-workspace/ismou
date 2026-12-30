import type { ProviderInput } from '@ismou-workspace/app-server';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';

/** What a consumer sent, validated with the type package's schema: a 400 saying what is wrong. */
export function parseOrRefuse<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const message = parsed.error.issues
    .map((issue) =>
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    )
    .join('; ');
  throw new HTTPException(400, { message });
}

export async function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: ProviderInput,
): Promise<z.output<Schema>> {
  return parseOrRefuse(schema, await input.json());
}

export function requireMethod(request: Request, method: string): void {
  if (request.method !== method) {
    throw new HTTPException(405, { message: `This operation takes ${method}.` });
  }
}

/** The body of one of the type's operations: a `POST` of its schema. */
export async function operationBody<Schema extends z.ZodType>(
  schema: Schema,
  request: Request,
): Promise<z.output<Schema>> {
  requireMethod(request, 'POST');
  return parseOrRefuse(schema, await request.json().catch(() => undefined));
}

export const done = () => new Response(null, { status: 204 });

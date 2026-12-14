import type { MdmFunctionsSchema } from '@rayfin-app/shared';
import { getRayfinClient } from './rayfin-client';

type Fn = keyof MdmFunctionsSchema;
export type MdmInput<K extends Fn> = MdmFunctionsSchema[K]['input']['input'];
export type MdmOutput<K extends Fn> = MdmFunctionsSchema[K]['output'];

const PREFIX = 'Function invocation failed: ';

/** Turns a rejected Function call into a message a user can read. Internal errors never leak details. */
export function functionErrorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (!raw.startsWith(PREFIX)) return raw;
  const rest = raw.slice(PREFIX.length);
  let body: { errorCode?: unknown; message?: unknown; invocationId?: unknown };
  try {
    body = JSON.parse(rest) as typeof body;
  } catch {
    return rest;
  }
  if (body.errorCode !== 'UserThrown' || typeof body.message !== 'string') {
    const generic = 'Something went wrong on the server. Try again; if it keeps happening, tell your administrator.';
    // The invocation id is the key into Fabric telemetry (operation_Id); see docs/operations.md.
    return typeof body.invocationId === 'string' && body.invocationId ? `${generic} Reference: ${body.invocationId}` : generic;
  }
  return body.message.startsWith('Forbidden: ') ? `You don't have permission: ${body.message.slice(11)}` : body.message;
}

/** Calls one MDM Function. Authorization failures reject with a readable message; fixable errors come back as `Result`. */
export async function mdm<K extends Fn>(name: K, input: MdmInput<K>): Promise<MdmOutput<K>> {
  const fns = (await getRayfinClient()).functions as unknown as Record<Fn, { invoke(a: { input: unknown }): Promise<unknown> }>;
  try {
    return (await fns[name].invoke({ input })) as MdmOutput<K>;
  } catch (e) {
    throw new Error(functionErrorMessage(e), { cause: e });
  }
}

import type { MdmFunctionsSchema } from '@rayfin-app/shared';
import { getRayfinClient } from './rayfin-client';

type Fn = keyof MdmFunctionsSchema;
export type MdmInput<K extends Fn> = MdmFunctionsSchema[K]['input']['input'];
export type MdmOutput<K extends Fn> = MdmFunctionsSchema[K]['output'];

/** Calls one MDM Function. Authorization failures reject; fixable errors come back as `Result`. */
export async function mdm<K extends Fn>(name: K, input: MdmInput<K>): Promise<MdmOutput<K>> {
  const fns = (await getRayfinClient()).functions as unknown as Record<Fn, { invoke(a: { input: unknown }): Promise<unknown> }>;
  return (await fns[name].invoke({ input })) as MdmOutput<K>;
}

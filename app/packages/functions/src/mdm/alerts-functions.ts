import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { AlertFailure, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, setting, type SqlContext } from '../db.js';
import { callerIdentity, canCreateModels } from './authz.js';
import { raiseAlerts } from './alerts.js';
import { fail, fe, ok } from './member-core.js';
import { eventstreamSender } from './notify.js';
import { refuse } from './refuse.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const MAX = 500;

const valid = (f: unknown): f is AlertFailure => {
  const x = f as AlertFailure;
  return !!x && typeof x.ref === 'string' && x.ref.length > 0 && x.ref.length <= 64 && typeof x.functionName === 'string'
    && x.functionName.length <= 128 && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at));
};

udf.func('raiseAlerts', async (input: In<'raiseAlerts'>, ctx: SqlContext): Promise<Result<{ received: number; new: number; notified: number }>> => {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canCreateModels(caller)) throw refuse('Forbidden: global administrators only');
  const fs: unknown[] = Array.isArray(input.failures) ? input.failures : [];
  if (fs.length > MAX) return fail([fe('failures', 'invalid', 'At most {MAX} failures', { MAX })]);
  if (!fs.every(valid)) return fail([fe('failures', 'invalid', 'Each failure needs ref, functionName and an ISO time at')]);
  const cs = setting(ctx, 'MDM_NOTIFY_EVENTSTREAM');
  return ok(await raiseAlerts(db, fs, { send: cs ? eventstreamSender(cs) : undefined, appUrl: setting(ctx, 'MDM_APP_URL') ?? '' }));
});

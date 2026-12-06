import { describe, expect, it } from 'vitest';
import { TRANSITIONS as server } from '../../functions/src/mdm/validate.js';
import { TRANSITIONS as ui } from '../../frontend/src/mdm/lifecycle.js';

describe('lifecycle mirror', () => {
  it('the UI offers exactly the transitions the server allows', () => expect(ui).toEqual(server));
});

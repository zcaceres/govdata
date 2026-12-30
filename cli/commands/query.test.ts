import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseRawTokens } from './query.ts';

const PROTOTYPE_KEYS = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'] as const;

describe('parseRawTokens (QC-6, I2)', () => {
  it('preserves prototype-property keys as own enumerable properties instead of dropping them', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...PROTOTYPE_KEYS), fc.stringMatching(/^[a-zA-Z0-9_-]{1,12}$/), (protoKey, value) => {
        const parsed = parseRawTokens(['code=00421', `${protoKey}=${value}`]);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(Object.keys(parsed.value)).toContain(protoKey);
        expect(Object.hasOwn(parsed.value, protoKey)).toBe(true);
        expect(parsed.value[protoKey]).toBe(value);
      }),
      { numRuns: 100 },
    );
  });
});

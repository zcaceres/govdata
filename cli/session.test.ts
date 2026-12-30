import { describe, expect, it } from 'vitest';
import { createSession } from './session.ts';

describe('a harness session', () => {
  it('names an unknown command', async () => {
    expect(await createSession().exec('teleport')).toEqual(['error: unknown command "teleport"; try help']);
    expect(await createSession().exec('toString')).toEqual(['error: unknown command "toString"; try help']);
  });

  it('ignores blank lines and comments', async () => {
    expect(await createSession().exec('   ')).toEqual([]);
    expect(await createSession().exec('# a note')).toEqual([]);
  });

  it('lists every command, by who does it', async () => {
    const help = await createSession().exec('help');
    expect(help.indexOf('What users do:')).toBeLessThan(help.indexOf('What the world does:'));
    expect(help).toContain('  clock | clock advance <30m|3h|14d> | clock set <ISO time>');
  });

  it('starts the world over on reset', async () => {
    const session = createSession();
    await session.exec('clock advance 1d');
    expect(await session.exec('reset')).toEqual(['the world is back to its fixtures']);
    expect(await session.exec('clock')).toEqual(['2026-01-05T09:00:00.000Z']);
  });

  it('rejects prototype-key unknown parameters like __proto__ in harness queries (QC-6, I2)', async () => {
    const session = createSession();
    expect(await session.exec('query sample-agency records code=00421 __proto__=1')).toEqual([
      'error: validation: unknown parameter "__proto__"',
    ]);
    expect(await session.exec('query sample-agency records code=00421 __proto__=1 __proto__=2')).toEqual([
      'error: validation: unknown parameter "__proto__"',
    ]);
  });

  it('stores the last yielded page in paginate pages so format works after either paginate mode', async () => {
    const session = createSession();
    const pages = await session.exec('paginate pages paged-agency by_page per_page=2');
    expect(pages).toHaveLength(3);
    expect(await session.exec('format summary')).toEqual(['paged-agency.by_page: 1 result (total: 5)']);
  });
});

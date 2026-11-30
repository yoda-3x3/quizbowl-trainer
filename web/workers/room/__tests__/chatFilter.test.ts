import { describe, expect, it } from 'vitest';
import { LINK_RE, MAX_CHAT_LEN, extractLinks, filterMessage } from '../chatFilter';

const body = (raw: string) => {
  const r = filterMessage(raw);
  if (!r.ok) throw new Error(`expected ok, got ${r.reason} for ${JSON.stringify(raw)}`);
  return r.body;
};
const reason = (raw: string) => {
  const r = filterMessage(raw);
  return r.ok ? null : r.reason;
};

describe('filterMessage: cleaning', () => {
  it('trims and rejects empty messages', () => {
    expect(body('  hello  ')).toBe('hello');
    expect(reason('')).toBe('empty');
    expect(reason('   \n\n  ')).toBe('empty');
    expect(reason('\u0000\u0007')).toBe('empty');
  });

  it('collapses runs of more than two newlines', () => {
    expect(body('a\n\n\n\n\nb')).toBe('a\n\nb');
    expect(body('a\n\nb')).toBe('a\n\nb');
    expect(body('a\r\n\r\n\r\nb')).toBe('a\n\nb');
  });

  it('strips control characters but keeps newlines', () => {
    expect(body('he\u0000l\u0008lo\nworld\u007F')).toBe('hello\nworld');
    expect(body('a\tb')).toBe('a b');
  });

  it('rejects messages over the limit, measured after trimming', () => {
    expect(MAX_CHAT_LEN).toBe(500);
    expect(body('x'.repeat(500))).toHaveLength(500);
    expect(body(`   ${'x'.repeat(500)}   `)).toHaveLength(500);
    expect(reason('x'.repeat(501))).toBe('too_long');
  });
});

describe('filterMessage: swear masking', () => {
  it('keeps the first letter and preserves length', () => {
    expect(body('fuck')).toBe('f***');
    expect(body('that was shitty')).toBe('that was s*****');
    expect(body('Fuck this bitch')).toBe('F*** this b****');
    expect(body('what an asshole!')).toBe('what an a******!');
    expect(body('motherfuckers')).toBe('m************');
    expect(body('fucking bullshit')).toBe('f****** b*******');
  });

  it('survives case, leetspeak and stretched letters', () => {
    expect(body('FUCK')).toBe('F***');
    expect(body('sh1t')).toBe('s***');
    expect(body('$hit')).toBe('$***');
    expect(body('5h17')).toBe('5***');
    expect(body('fuuuuck')).toBe('f******');
    expect(body('shiiiiitttty')).toBe('s***********');
    expect(body('@$$hole')).toBe('@******');
    expect(body('b1tch')).toBe('b****');
  });

  it('survives single separators between letters', () => {
    expect(body('f.u.c.k')).toBe('f******');
    expect(body('f u c k off')).toBe('f****** off');
    expect(body('f-u-c-k')).toBe('f******');
    expect(body('f_u_c_k')).toBe('f******');
    expect(body('s.h.1.t')).toBe('s******');
  });

  it('masks every occurrence', () => {
    expect(body('shit shit')).toBe('s*** s***');
  });
});

describe('filterMessage: blocked language', () => {
  // The lists live in chatFilter.ts; tests use representative entries.
  it('rejects slurs, including evasions', () => {
    expect(reason('you faggot')).toBe('blocked_language');
    expect(reason('FAGGOT')).toBe('blocked_language');
    expect(reason('f4gg0t')).toBe('blocked_language');
    expect(reason('faaaggot')).toBe('blocked_language');
    expect(reason('f.a.g.g.o.t')).toBe('blocked_language');
    expect(reason('k i k e')).toBe('blocked_language');
    expect(reason('what a retard')).toBe('blocked_language');
    // Physics: "retarded potential" is a real answerline.
    expect(filterMessage('retarded potential')).toEqual({ ok: true, body: 'retarded potential' });
    expect(reason('n1gg3r')).toBe('blocked_language');
    expect(reason('w3tb4ck')).toBe('blocked_language');
  });

  it('rejects explicit sexual terms', () => {
    expect(reason('send porn')).toBe('blocked_language');
    expect(reason('p0rn0')).toBe('blocked_language');
    expect(reason('blowjob')).toBe('blocked_language');
    expect(reason('d-i-l-d-o')).toBe('blocked_language');
  });

  it('rejects the whole message even alongside maskable swears', () => {
    expect(reason('fuck you, faggot')).toBe('blocked_language');
  });
});

describe('filterMessage: innocent words pass untouched', () => {
  const innocent = [
    // Scunthorpe problem
    'class',
    'assess',
    'Scunthorpe',
    'cocktail',
    'Shitake mushrooms',
    'therapist',
    'grape',
    'passing assignment',
    'Wankel engine',
    'Pakistani',
    'pornography law',
    // Quizbowl false positives
    'Moby-Dick',
    'Philip K. Dick',
    'Dick Cheney',
    'Joseph Hooker',
    'Gay-Lussac',
    'Marvin Gaye',
    'Cox',
    'George Bush',
    'Fanny Burney',
    'Wang Wei',
    'Lyndon Johnson',
    'Hoe (printing press)',
    'Cockcroft',
    'Uranus',
    'Sussex',
    'Essex',
    'Dikembe',
    'Titicaca',
    'Aphrodite',
    'Dick Van Dyke',
    'U.S.A. and U.K.',
    'cum laude',
  ];
  for (const text of innocent) {
    it(text, () => {
      expect(body(text)).toBe(text);
    });
  }
});

describe('links', () => {
  it('leaves URLs untouched', () => {
    const url = 'https://example.com/shit/fuck?q=porn';
    expect(body(`look ${url}`)).toBe(`look ${url}`);
    expect(body('www.fuckthis.com')).toBe('www.fuckthis.com');
  });

  it('still filters text around a link', () => {
    expect(body('fuck https://example.com')).toBe('f*** https://example.com');
  });

  it('extracts http(s) URLs and bare www hosts', () => {
    expect(
      extractLinks('see https://qbreader.org/db and http://a.b/c, also www.wikipedia.org.'),
    ).toEqual(['https://qbreader.org/db', 'http://a.b/c', 'www.wikipedia.org']);
    expect(extractLinks('(https://en.wikipedia.org/wiki/Hoe_(printing_press))')).toEqual([
      'https://en.wikipedia.org/wiki/Hoe_(printing_press)',
    ]);
    expect(extractLinks('no links here, just example.com')).toEqual([]);
  });

  it('exports a reusable global LINK_RE', () => {
    expect(LINK_RE.flags).toContain('g');
    expect('go to www.x.org now'.match(LINK_RE)).toEqual(['www.x.org']);
  });
});

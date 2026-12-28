import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  formatTranscript,
  type FormatOptions,
  type VocabularyEntry,
} from '../src/formatting/index.js';

function opts(overrides: Partial<FormatOptions> = {}): FormatOptions {
  return {
    cleanup: true,
    vocabulary: [],
    style: 'dictation',
    language: 'en',
    ...overrides,
  };
}

describe('formatTranscript: README core examples', () => {
  it('formats the README timeout self-correction example exactly', () => {
    const out = formatTranscript(
      'Set the timeout to forty, sorry, fourteen seconds',
      opts({ cleanup: true, style: 'dictation', language: 'en' }),
    );
    assert.equal(out, 'Set the timeout to 14 seconds.');
  });

  it('preserves identifiers and never treats speech as actions', () => {
    assert.equal(
      formatTranscript('Open SpeechService.ts on tess-1', opts()),
      'Open SpeechService.ts on tess-1.',
    );
    assert.equal(
      formatTranscript('Open `SpeechService.ts` on `tess-1`', opts()),
      'Open `SpeechService.ts` on `tess-1`.',
    );
    assert.equal(formatTranscript('delete that', opts()), 'Delete that.');
    assert.equal(
      formatTranscript('Write hello then delete that', opts()),
      'Write hello then delete that.',
    );
  });

  it('preserves tentative multi-clause draft without dropping intent', () => {
    const out = formatTranscript(
      'Send it to Dell… actually, just show me what would happen',
      opts(),
    );
    assert.equal(out, 'Send it to Dell… actually, just show me what would happen.');
  });

  it('keeps "One undo" as words instead of turning into "1 undo"', () => {
    assert.equal(
      formatTranscript('One undo should restore the paragraph', opts()),
      'One undo should restore the paragraph.',
    );
  });
});

describe('formatTranscript: verbatim and cleanup:false semantics', () => {
  const vocab: VocabularyEntry[] = [
    { term: 'SpeechService.ts', aliases: ['speech service dot ts'] },
    { term: 'tess-1', aliases: ['test one'] },
    { term: 'PostgreSQL', aliases: [] },
  ];

  it('verbatim returns raw completely untouched regardless of cleanup or vocabulary', () => {
    const raw = '  um, open speech service dot ts on test one, forty, sorry, fourteen seconds  ';
    assert.equal(
      formatTranscript(raw, opts({ style: 'verbatim', cleanup: true, vocabulary: vocab })),
      raw,
    );
    assert.equal(
      formatTranscript(raw, opts({ style: 'verbatim', cleanup: false, vocabulary: vocab })),
      raw,
    );
  });

  it('cleanup:false avoids changes except explicit literal vocabulary aliases', () => {
    const raw = 'um, open speech service dot ts and postgresql on test one, forty seconds';
    const out = formatTranscript(
      raw,
      opts({ cleanup: false, style: 'dictation', vocabulary: vocab }),
    );
    // Explicit aliases applied; bare term casing ("postgresql"), fillers, numbers, case, and period untouched.
    assert.equal(out, 'um, open SpeechService.ts and postgresql on tess-1, forty seconds');
  });

  it('cleanup:false still avoids style reformatting across all non-verbatim styles', () => {
    const raw = 'hi kris, check test one, forty seconds';
    for (const style of ['dictation', 'message', 'email', 'note', 'list'] as const) {
      assert.equal(
        formatTranscript(raw, opts({ cleanup: false, style, vocabulary: vocab })),
        'hi kris, check tess-1, forty seconds',
      );
    }
  });
});

describe('formatTranscript: literal vocabulary & dictionary boundaries', () => {
  it('replaces explicit aliases and canonicalizes terms at literal word boundaries', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'SpeechService.ts', aliases: ['speech service dot ts'] },
      { term: 'tess-1', aliases: ['test one'] },
      { term: 'PostgreSQL', aliases: ['post gres'] },
    ];
    assert.equal(
      formatTranscript('open speech service dot ts on test one with postgresql', opts({ vocabulary })),
      'Open SpeechService.ts on tess-1 with PostgreSQL.',
    );
    assert.equal(
      formatTranscript('open speechservice.ts on post gres', opts({ vocabulary })),
      'Open SpeechService.ts on PostgreSQL.',
    );
  });

  it('prefers longest matching alias and never cascades replacements', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'Whisper', aliases: ['whisper'] },
      { term: 'Superwhisper', aliases: ['super whisper'] },
      { term: 'Alpha Beta', aliases: ['x-code'] },
      { term: 'Gamma', aliases: ['Alpha'] },
    ];
    assert.equal(
      formatTranscript('super whisper uses whisper and x-code', opts({ vocabulary })),
      'Superwhisper uses Whisper and Alpha Beta.',
    );
  });

  it('skips ambiguous conflicting aliases mapping to different terms', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'tess-1', aliases: ['test box'] },
      { term: 'tess-2', aliases: ['test box'] },
    ];
    assert.equal(
      formatTranscript('deploy to test box', opts({ vocabulary })),
      'Deploy to test box.',
    );
  });

  it('never rewrites substrings, paths, URLs, flags, identifiers, or contractions', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'Tess', aliases: ['test'] },
      { term: 'Donald', aliases: ['don'] },
    ];
    const input =
      "testing my-test --test --flag=test test_one src/test/file.ts https://test.com/a?test=1 foo.test don't touch `test`";
    const expected =
      "Testing my-test --test --flag=test test_one src/test/file.ts https://test.com/a?test=1 foo.test don't touch `test`.";
    assert.equal(formatTranscript(input, opts({ vocabulary })), expected);
  });

  it('supports symbol-containing terms, curly apostrophes, and sentence-start vocab casing', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'C++', aliases: ['c plus plus'] },
      { term: '.env', aliases: ['dot env'] },
      { term: '--dry-run', aliases: ['dry run flag'] },
      { term: "O'Reilly", aliases: ['o reilly'] },
      { term: 'tess-1', aliases: ['test one'] },
    ];
    assert.equal(
      formatTranscript(
        'test one runs c plus plus with dry run flag and dot env from o’reilly',
        opts({ vocabulary }),
      ),
      "tess-1 runs C++ with --dry-run and .env from O'Reilly.",
    );
  });

  it('recovers multi-word alias interrupted by a vocal filler', () => {
    const vocabulary: VocabularyEntry[] = [{ term: 'tess-1', aliases: ['test one'] }];
    assert.equal(
      formatTranscript('deploy to test, um, one', opts({ vocabulary })),
      'Deploy to tess-1.',
    );
  });
});

describe('formatTranscript: preservation of technical tokens, negation, and emphasis', () => {
  it('preserves URLs, emails, paths, flags, and code identifiers untouched', () => {
    const raw =
      'check https://example.com/v1/forty-two?a=1&b=two and ./src/formatting/index.ts and C:\\Users\\kris\\notes.txt with --timeout=forty -rf for kris+test@example.com using formatTranscript max_retries node:assert/strict v1.2.3 ES2023';
    const expected =
      'Check https://example.com/v1/forty-two?a=1&b=two and ./src/formatting/index.ts and C:\\Users\\kris\\notes.txt with --timeout=forty -rf for kris+test@example.com using formatTranscript max_retries node:assert/strict v1.2.3 ES2023.';
    assert.equal(formatTranscript(raw, opts()), expected);
  });

  it('preserves negation and intent', () => {
    assert.equal(formatTranscript('Do not delete that', opts()), 'Do not delete that.');
    assert.equal(formatTranscript("No, don't send it", opts()), "No, don't send it.");
    assert.equal(formatTranscript('Not forty, fourteen', opts()), 'Not 40, 14.');
    assert.equal(formatTranscript('I did not say yes', opts()), 'I did not say yes.');
  });

  it('preserves repeated emphasis and grammatical doubles while removing accidental stutters', () => {
    assert.equal(
      formatTranscript('That is very, very important', opts()),
      'That is very, very important.',
    );
    assert.equal(
      formatTranscript('It was really really fast', opts()),
      'It was really really fast.',
    );
    assert.equal(formatTranscript('No, no, no, stop', opts()), 'No, no, no, stop.');
    assert.equal(formatTranscript('Wait, wait, check this', opts()), 'Wait, wait, check this.');
    assert.equal(formatTranscript('I know that that works', opts()), 'I know that that works.');
    assert.equal(formatTranscript('He had had enough', opts()), 'He had had enough.');
    assert.equal(
      formatTranscript('I I think we we should check the the logs', opts()),
      'I think we should check the logs.',
    );
  });
});

describe('formatTranscript: conservative spoken punctuation', () => {
  it('converts explicit spoken punctuation cleanly', () => {
    assert.equal(
      formatTranscript('hello comma how are you question mark', opts()),
      'Hello, how are you?',
    );
    assert.equal(
      formatTranscript('great job exclamation mark', opts()),
      'Great job!',
    );
    assert.equal(
      formatTranscript('note colon check open parenthesis local close parenthesis logs semicolon then retry', opts()),
      'Note: check (local) logs; then retry.',
    );
    assert.equal(
      formatTranscript('he said open quote ship it close quote', opts()),
      'He said "ship it".',
    );
    assert.equal(
      formatTranscript('first line period new paragraph second paragraph', opts()),
      'First line.\n\nSecond paragraph.',
    );
    assert.equal(
      formatTranscript('fast em dash reliable', opts()),
      'Fast — reliable.',
    );
  });

  it('guards ordinary words from false-positive punctuation conversion', () => {
    assert.equal(
      formatTranscript('we are in a quiet period', opts()),
      'We are in a quiet period.',
    );
    assert.equal(
      formatTranscript('wait for the grace period', opts()),
      'Wait for the grace period.',
    );
    assert.equal(
      formatTranscript('over a thirty day period', opts()),
      'Over a 30 day period.',
    );
    assert.equal(
      formatTranscript('for a period of two weeks', opts()),
      'For a period of 2 weeks.',
    );
    assert.equal(
      formatTranscript('add a question mark and a trailing comma here', opts()),
      'Add a question mark and a trailing comma here.',
    );
    assert.equal(
      formatTranscript('use comma separated values in a new line of code', opts()),
      'Use comma separated values in a new line of code.',
    );
    assert.equal(
      formatTranscript('use a colon here', opts()),
      'Use a colon here.',
    );
  });
});

describe('formatTranscript: filler & self-correction cleanup', () => {
  it('removes pure hesitations and comma-bounded fillers without harming real speech', () => {
    assert.equal(
      formatTranscript('Um, we should, uh, ship it, um, today', opts()),
      'We should ship it today.',
    );
    assert.equal(
      formatTranscript('We should, you know, test it first', opts()),
      'We should test it first.',
    );
    assert.equal(
      formatTranscript('It was, like, really fast', opts()),
      'It was really fast.',
    );
    assert.equal(formatTranscript('I like TypeScript', opts()), 'I like TypeScript.');
    assert.equal(
      formatTranscript('If you like, we can go', opts()),
      'If you like, we can go.',
    );
    assert.equal(
      formatTranscript('Something, like, ten minutes', opts()),
      'Something, like, 10 minutes.',
    );
    assert.equal(formatTranscript('Uh-huh, got it', opts()), 'Uh-huh, got it.');
    assert.equal(formatTranscript('Uh-oh, it crashed', opts()), 'Uh-oh, it crashed.');
    assert.equal(formatTranscript('Take him to the ER', opts()), 'Take him to the ER.');
    assert.equal(formatTranscript('um, uh', opts()), '');
  });

  it('handles local, same-category, and anchor self-corrections conservatively', () => {
    assert.equal(
      formatTranscript('Set the timeout to forty, um, sorry, fourteen seconds', opts()),
      'Set the timeout to 14 seconds.',
    );
    assert.equal(
      formatTranscript('Set it to forty two, sorry, forty five', opts()),
      'Set it to 45.',
    );
    assert.equal(
      formatTranscript('Wait five, no, ten minutes', opts()),
      'Wait 10 minutes.',
    );
    assert.equal(
      formatTranscript('Set the timeout to fourteen, sorry, five', opts()),
      'Set the timeout to 5.',
    );
    assert.equal(
      formatTranscript('Meet on Monday, actually Tuesday', opts()),
      'Meet on Tuesday.',
    );
    assert.equal(
      formatTranscript('Send it to Dell, sorry, to Kris', opts()),
      'Send it to Kris.',
    );
    assert.equal(
      formatTranscript('We should meet on Monday, actually on Tuesday', opts()),
      'We should meet on Tuesday.',
    );
    assert.equal(
      formatTranscript('Use the green, sorry, blue button', opts()),
      'Use the blue button.',
    );
    assert.equal(
      formatTranscript('Run --dry-run, actually --force', opts()),
      'Run --force.',
    );
    assert.equal(
      formatTranscript('Deploy to test one, sorry, test two', opts({
        vocabulary: [
          { term: 'tess-1', aliases: ['test one'] },
          { term: 'tess-2', aliases: ['test two'] },
        ],
      })),
      'Deploy to tess-2.',
    );
  });

  it('never strips apologies or unanchored "actually" clauses', () => {
    assert.equal(formatTranscript("I'm sorry, I missed the call", opts()), "I'm sorry, I missed the call.");
    assert.equal(formatTranscript('Sorry, I was late', opts()), 'Sorry, I was late.');
    assert.equal(formatTranscript('I feel sorry for him', opts()), 'I feel sorry for him.');
    assert.equal(
      formatTranscript('We shipped it to Dell, actually they asked for a demo', opts()),
      'We shipped it to Dell, actually they asked for a demo.',
    );
    assert.equal(formatTranscript('It is not actually broken', opts()), 'It is not actually broken.');
  });
});

describe('formatTranscript: number conversion', () => {
  it('converts cardinals, decimals, negatives, percentages, years, codes, and ranges', () => {
    assert.equal(
      formatTranscript('two hundred and fifty milliseconds', opts()),
      '250 milliseconds.',
    );
    assert.equal(
      formatTranscript('three point one four and zero point zero five', opts()),
      '3.14 and 0.05.',
    );
    assert.equal(
      formatTranscript('minus five to negative ten degrees', opts()),
      '-5 to -10 degrees.',
    );
    assert.equal(
      formatTranscript('fifty percent and three point five percent', opts()),
      '50% and 3.5%.',
    );
    assert.equal(
      formatTranscript('shipped in twenty twenty six', opts()),
      'Shipped in 2026.',
    );
    assert.equal(
      formatTranscript('port eight zero eight zero returned error four zero four', opts()),
      'Port 8080 returned error 404.',
    );
    assert.equal(
      formatTranscript('check line five and version three in two to five seconds', opts()),
      'Check line 5 and version 3 in 2 to 5 seconds.',
    );
    assert.equal(
      formatTranscript('set timeout to one second', opts()),
      'Set timeout to 1 second.',
    );
  });

  it('leaves small non-numeric prose words untouched', () => {
    assert.equal(
      formatTranscript('no one saw this one of the files', opts()),
      'No one saw this one of the files.',
    );
    assert.equal(
      formatTranscript('wait one moment for a hundred reasons', opts()),
      'Wait one moment for a hundred reasons.',
    );
  });
});

describe('formatTranscript: language-sensitive behavior', () => {
  it('handles French fillers, self-correction, punctuation, decimals, and articles', () => {
    assert.equal(
      formatTranscript(
        'euh mettre le délai à quarante, pardon, quatorze secondes',
        opts({ language: 'fr-FR' }),
      ),
      'Mettre le délai à 14 secondes.',
    );
    assert.equal(
      formatTranscript(
        "bonjour virgule comment ça va point d'interrogation",
        opts({ language: 'fr' }),
      ),
      'Bonjour, comment ça va?',
    );
    assert.equal(
      formatTranscript('un fichier de trois virgule cinq secondes', opts({ language: 'fr' })),
      'Un fichier de 3,5 secondes.',
    );
  });

  it('handles German fillers, compounds, decimals, and preserves noun capitalization', () => {
    assert.equal(
      formatTranscript(
        'ähm der Timeout ist vierzig, entschuldigung, vierundzwanzig Sekunden',
        opts({ language: 'de-DE' }),
      ),
      'Der Timeout ist 24 Sekunden.',
    );
    assert.equal(
      formatTranscript('ein Test dauert drei Komma fünf Sekunden', opts({ language: 'de' })),
      'Ein Test dauert 3,5 Sekunden.',
    );
    assert.equal(
      formatTranscript('Hallo Komma funktioniert der Test Fragezeichen', opts({ language: 'de' })),
      'Hallo, funktioniert der Test?',
    );
  });

  it('handles Spanish fillers, self-correction, numbers, and inverted punctuation', () => {
    assert.equal(
      formatTranscript(
        'eh cambiar el límite a cuarenta, perdón, treinta y cinco segundos',
        opts({ language: 'es-ES' }),
      ),
      'Cambiar el límite a 35 segundos.',
    );
    assert.equal(
      formatTranscript('¿cómo estás?', opts({ language: 'es' })),
      '¿Cómo estás?',
    );
    assert.equal(
      formatTranscript('dura tres coma cinco segundos', opts({ language: 'es' })),
      'Dura 3,5 segundos.',
    );
  });

  it('handles CJK punctuation without applying English rules or ASCII punctuation', () => {
    assert.equal(formatTranscript('こんにちは', opts({ language: 'ja' })), 'こんにちは。');
    assert.equal(formatTranscript('你好世界', opts({ language: 'zh-CN' })), '你好世界。');
    // English rules do not mutate English tokens in non-English language contexts
    assert.equal(
      formatTranscript('kot i pies', opts({ language: 'pl' })),
      'Kot i pies.',
    );
  });
});

describe('formatTranscript: styles (dictation, message, email, note, list)', () => {
  it('dictation capitalizes sentences, infers safe questions, and respects abbreviations', () => {
    assert.equal(
      formatTranscript('can you check tess-1', opts({ style: 'dictation' })),
      'Can you check tess-1?',
    );
    assert.equal(
      formatTranscript('what is the timeout', opts({ style: 'dictation' })),
      'What is the timeout?',
    );
    assert.equal(
      formatTranscript('what a great idea', opts({ style: 'dictation' })),
      'What a great idea.',
    );
    assert.equal(
      formatTranscript('how to configure tess-1', opts({ style: 'dictation' })),
      'How to configure tess-1.',
    );
    assert.equal(
      formatTranscript('have a nice day', opts({ style: 'dictation' })),
      'Have a nice day.',
    );
    assert.equal(
      formatTranscript('ask Dr. Smith about e.g. timeouts', opts({ style: 'dictation' })),
      'Ask Dr. Smith about e.g. timeouts.',
    );
    assert.equal(
      formatTranscript("i think i'll test it", opts({ style: 'dictation' })),
      "I think I'll test it.",
    );
  });

  it('message style keeps single sentences casual while preserving questions, exclamations, and explicit periods', () => {
    assert.equal(
      formatTranscript('Set the timeout to forty, sorry, fourteen seconds.', opts({ style: 'message' })),
      'Set the timeout to 14 seconds',
    );
    assert.equal(
      formatTranscript('hey kris can you check tess-1', opts({ style: 'message' })),
      'Hey Kris, can you check tess-1?',
    );
    assert.equal(
      formatTranscript('sounds good!', opts({ style: 'message' })),
      'Sounds good!',
    );
    assert.equal(
      formatTranscript('ship it period', opts({ style: 'message' })),
      'Ship it.',
    );
    assert.equal(
      formatTranscript('Checked the logs. Everything passed.', opts({ style: 'message' })),
      'Checked the logs. Everything passed.',
    );
  });

  it('email style structures greetings, body, and sign-offs without breaking "thanks for..." clauses', () => {
    assert.equal(
      formatTranscript(
        'hi kris, can you review SpeechService.ts on tess-1? best regards, alex',
        opts({ style: 'email' }),
      ),
      'Hi Kris,\n\nCan you review SpeechService.ts on tess-1?\n\nBest regards,\nAlex',
    );
    assert.equal(
      formatTranscript(
        'Hi team, the build is green. Thanks for checking the logs yesterday.',
        opts({ style: 'email' }),
      ),
      'Hi team,\n\nThe build is green. Thanks for checking the logs yesterday.',
    );
  });

  it('note style formats plain prose cleanly and structures headers with lists', () => {
    assert.equal(
      formatTranscript('remember to set timeout to fourteen seconds', opts({ style: 'note' })),
      'Remember to set timeout to 14 seconds.',
    );
    assert.equal(
      formatTranscript(
        'Action items: check SpeechService.ts, update tess-1, and run tests',
        opts({ style: 'note' }),
      ),
      'Action items:\n- Check SpeechService.ts\n- Update tess-1\n- Run tests',
    );
  });

  it('list style handles comma lists, headers, ordinals, bullets, newlines, and avoids splitting subordinate clauses', () => {
    assert.equal(
      formatTranscript('apples, bananas, and pears', opts({ style: 'list' })),
      '- Apples\n- Bananas\n- Pears',
    );
    assert.equal(
      formatTranscript('Shopping list: milk, eggs, and bread', opts({ style: 'list' })),
      'Shopping list:\n- Milk\n- Eggs\n- Bread',
    );
    assert.equal(
      formatTranscript(
        'first check SpeechService.ts, second update tess-1, third run tests',
        opts({ style: 'list' }),
      ),
      '1. Check SpeechService.ts\n2. Update tess-1\n3. Run tests',
    );
    assert.equal(
      formatTranscript('bullet check logs bullet fix bug bullet ship it', opts({ style: 'list' })),
      '- Check logs\n- Fix bug\n- Ship it',
    );
    assert.equal(
      formatTranscript('milk new line eggs new line bread', opts({ style: 'list' })),
      '- Milk\n- Eggs\n- Bread',
    );
    assert.equal(
      formatTranscript('After checking the logs, we should update tess-1', opts({ style: 'list' })),
      '- After checking the logs, we should update tess-1',
    );
  });
});

describe('formatTranscript: edge cases, idempotence, and performance', () => {
  it('handles empty/whitespace strings and PUA sentinel characters safely', () => {
    assert.equal(formatTranscript('', opts()), '');
    assert.equal(formatTranscript('   \t\n  ', opts()), '');
    assert.equal(
      formatTranscript('\uE000 open SpeechService.ts \uE001', opts()),
      '\uE000 open SpeechService.ts \uE001.',
    );
  });

  it('is deterministic and idempotent across all styles', () => {
    const vocabulary: VocabularyEntry[] = [
      { term: 'SpeechService.ts', aliases: ['speech service dot ts'] },
      { term: 'tess-1', aliases: ['test one'] },
    ];
    const cases: Array<{ input: string; style: FormatOptions['style'] }> = [
      { input: 'Set the timeout to forty, sorry, fourteen seconds', style: 'verbatim' },
      { input: 'Set the timeout to forty, sorry, fourteen seconds', style: 'dictation' },
      { input: 'hey kris can you check test one', style: 'message' },
      { input: 'hi kris, check speech service dot ts on test one. thanks, alex', style: 'email' },
      { input: 'Action items: check speech service dot ts, update test one, and test', style: 'note' },
      { input: 'first check speech service dot ts, second update test one', style: 'list' },
    ];
    for (const { input, style } of cases) {
      const options = opts({ style, vocabulary });
      const once = formatTranscript(input, options);
      const twice = formatTranscript(once, options);
      assert.equal(twice, once, `not idempotent for style=${style}`);
    }
  });

  it('processes every correction in a long transcript within the CPU budget', (t) => {
    const chunk = 'um, set the timeout to forty, sorry, fourteen seconds on tess-1. ';
    const large = chunk.repeat(400);
    // Measure the work itself. CI and shared desktops can throttle a process
    // or deschedule it for longer than this budget.
    const wall = performance.now();
    const start = process.cpuUsage();
    const out = formatTranscript(large, opts());
    const cpu = process.cpuUsage(start);
    const elapsedMs = (cpu.user + cpu.system) / 1000;
    t.diagnostic(`400 corrections in ${elapsedMs.toFixed(1)} ms CPU, ${(performance.now() - wall).toFixed(1)} ms elapsed`);
    assert.equal(out, 'Set the timeout to 14 seconds on tess-1. '.repeat(400).trim());
    assert.ok(elapsedMs < 1000, `expected <1000ms CPU, got ${elapsedMs.toFixed(1)}ms`);
  });
});

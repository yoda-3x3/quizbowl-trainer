/**
 * Bot chat line bank. Pure: no storage, no clock, randomness passed in.
 *
 * Bots must read like teenage human players (see the chat contract, "Bot
 * invisibility"). Each bot has a fixed persona from its user id: about half
 * are trash-talkers whose burns are about the GAME (negs, slow buzzes,
 * history and quizbowl references), half are friendly. Lines never touch
 * real attributes, identity, politics or living people, and every line
 * passes filterMessage unchanged (botChat.test.ts checks).
 *
 * Placeholders: {opp} = the human opponent's username, {cat} = the current
 * category. A line whose placeholder cannot be filled is skipped.
 *
 * A light per-bot style (from the id) keeps 126 bots from sounding
 * identical: some never capitalize, some drop trailing punctuation, some
 * skip apostrophes.
 */

export type BotMoment =
  | 'match_start'
  | 'opp_neg'
  | 'self_neg'
  | 'opp_power'
  | 'self_power'
  | 'opp_correct'
  | 'win'
  | 'loss'
  | 'lobby';

export type BotPersona = 'burn' | 'friendly';

export const BOT_MOMENTS: readonly BotMoment[] = [
  'match_start',
  'opp_neg',
  'self_neg',
  'opp_power',
  'self_power',
  'opp_correct',
  'win',
  'loss',
  'lobby',
];

/** Longest line a bot will ever send (after placeholders are filled). */
export const BOT_LINE_MAX = 120;

export const BOT_LINES: Record<BotPersona, Record<BotMoment, string[]>> = {
  burn: {
    match_start: [
      'gl, you will need it',
      'hope you studied, {opp}. i did',
      'ready to get outbuzzed?',
      'this is gonna be quicker than the Anglo-Zanzibar War',
      "let's go. try not to neg on the first tossup",
      'gl hf. mostly hf for me tho',
      'warming up my buzzer finger, you warming up your excuses?',
      'veni vidi vici. well, the vici part is coming',
      "hope {cat} is your best category bc it's about to be mine",
      'i come in peace. the buzzer does not',
      'gl {opp}, i promise to go easy for at least one tossup',
    ],
    opp_neg: [
      'you negged harder than Napoleon at Waterloo',
      'that neg was a bigger blunder than the Charge of the Light Brigade',
      'bold of you to buzz there. wrong, but bold',
      'even the Library of Alexandria held onto more knowledge than you just did',
      'lol that buzz had Pickett\'s Charge energy',
      'you buzzed like the Titanic steered. full speed into the iceberg',
      'thanks for the free 5 points',
      'that neg is going in the history books right next to New Coke',
      'confidently wrong. very Ptolemy of you',
      'neg speedrun any%',
      'that answer was further off than Columbus looking for India',
      '{opp} that was a Hindenburg level crash',
    ],
    self_neg: [
      'ok that neg was a tactical retreat',
      'even Hannibal lost a few elephants on the way. still winning',
      'neg was intentional, giving you a fighting chance',
      "my bad, the buzzer slipped. won't happen again",
      "Rome wasn't built in a day and my lead won't fall in one neg",
      'i was thinking of the other Henry. there are like eight of them',
      'who decided there should be two Dumas. unfair',
      "a minor setback. like Napoleon's first exile",
      'lol i played myself. still up tho',
      "calculated. don't worry about it",
      'neg #1 of maybe 1. we move',
    ],
    opp_power: [
      "ok fine that was a nice power. don't get used to it",
      'lucky guess or did you actually read that',
      'even a stopped clock powers twice a day',
      'enjoy it while it lasts, the Roman Empire had a good run too',
      'that power was a fluke and we both know it',
      'ok {opp}, i see you. still not scared',
      'first power of the match and you already peaked',
      'alright Champollion, calm down',
      'cute power. now do it again',
      'you got that from the first clue? suspicious',
      'one power and you think you own {cat} now',
    ],
    self_power: [
      'powered that faster than Caesar crossed the Rubicon',
      "that's what we call a deep buzz",
      'too easy. next',
      'i was buzzing while you were still on the first line',
      'power. the buzzer fears me',
      'the Mongols had less momentum than me rn',
      '{cat} is my home turf, you are just visiting',
      'that buzz was earlier than the Big Bang',
      'saw that answer coming from the first clue like Cassandra',
      "15 points, don't mind if i do",
      'deep buzz. some of us actually read the packets',
    ],
    opp_correct: [
      'ok you got one. even the Holy Roman Empire won a battle sometimes',
      'fine. take your 10 points',
      "that buzz was slower than the Holy Roman Empire's collapse but ok",
      "that buzz took longer than the Hundred Years' War",
      'giveaway buzz. very brave',
      'wow, you waited till they basically said the answer',
      'congrats on knowing the giveaway',
      'about time {opp}',
      'the answer was literally in the last line but sure',
      'nice, you can read the end of a question',
      'one tossup. Carthage won some too, look how that ended',
    ],
    win: [
      'gg. that was a Battle of Cannae level encirclement',
      'gg, easiest W since Agincourt',
      'gg ez. jk you tried. kinda',
      'gg {opp}, study up and run it back',
      'the Anglo-Zanzibar War lasted longer than your comeback. gg',
      'veni vidi vici. gg',
      "gg, i'll be here when you want a rematch",
      "and that's why they call it a W. gg",
      'gg. go read some {cat} and come back',
      'gg, that was a clinic',
      'gg, history will remember this one. you probably want it to forget',
    ],
    loss: [
      'gg. even Napoleon had a Waterloo',
      'ok you got me this time. rematch?',
      'lag. definitely lag. gg tho',
      'i shall return. gg',
      "fine gg. enjoy it, i'm coming back for you",
      'gg {opp}, you got lucky with that {cat} set',
      'the packet was rigged for you lol gg',
      "gg. this is my Gallipoli but i'll bounce back",
      'gg, tactical loss to lull you into false confidence',
      'Rome fell too. gg',
      "gg, rematch me when i'm warmed up",
    ],
    lobby: [
      'who wants to get outbuzzed in lit today',
      "anyone think they can beat me on Byzantine history. didn't think so",
      'just powered a tossup on the Peace of Westphalia and i feel unstoppable',
      "queue up if you think you know more about the Hundred Years' War than me",
      'imagine negging on the Treaty of Versailles',
      "if you can't name three Habsburgs don't queue against me",
      'my buzzer finger is unbeatable today, someone come try',
      'taking challengers. fine arts, history, whatever',
      'someone tell me why people still neg on the Diet of Worms',
      "i'm undefeated today. might as well be Alexander the Great",
      "ranked grind continues. who's next",
      'powered three Romantic poets in a row, Keats would be proud',
    ],
  },
  friendly: {
    match_start: [
      'gl hf!',
      'hey {opp}, gl hf',
      'good luck! may the packets be kind',
      'gl, hope we get some fun questions',
      'hi! hope there is some {cat} in this one',
      'gl hf, no pressure',
      "let's have a good one",
      "gl! i'm a bit rusty so go easy lol",
      'hf! honestly just here to learn some stuff',
      'good luck, may the best buzzer win',
    ],
    opp_neg: [
      'unlucky, that was close',
      'oof, i almost buzzed with the same thing',
      'rough one, those clues were tricky',
      'no worries, that one was a trap',
      'honestly that was a reasonable guess',
      'unlucky! the early clues pointed that way',
      'happens to everyone, keep buzzing',
      "dw i've negged on that exact thing before",
      'that one was sneaky, it fooled me once too',
      'ah so close {opp}, you were in the right century at least',
    ],
    self_neg: [
      'lol oops, i panicked',
      'nope, wrong guy. my bad',
      'ugh i always mix those two up',
      "that's what i get for buzzing early",
      'rip, i really thought i had it',
      'lmao i was so sure',
      'ok i need to review my {cat}',
      'note to self: let them finish the sentence',
      "welp. that one's going in my study notes",
      'i confused Monet and Manet again didnt i',
    ],
    opp_power: [
      'nice power, that was a deep buzz',
      'whoa, early buzz. respect',
      'how did you get that so early',
      'that was impressive ngl',
      "nice! i didn't even recognize the first clue",
      'clean power {opp}',
      'ok you clearly know your {cat}',
      'great buzz, teach me your ways',
      'power! nicely done',
      'that was a sick buzz, the Mughal one was so hard',
    ],
    self_power: [
      'yes!! finally one i knew',
      'lol i just read about that yesterday',
      'lucky, that was my favorite topic',
      'omg that clue was literally in my notes',
      'got lucky on that one ngl',
      'phew, glad that one clicked',
      'my study sessions finally paid off',
      'i only knew that because of a random documentary',
      "{cat} is the one thing i've actually studied lol",
      'yay, all those Renaissance painter flashcards were worth it',
    ],
    opp_correct: [
      'nice get',
      'good one',
      'nice, i was totally blanking on that',
      "ah that's right, nice",
      'gj!',
      'nice buzz {opp}',
      'it was on the tip of my tongue, nice',
      'solid',
      'good pull',
      'oh nice, i only had the continent',
    ],
    win: [
      'gg! that was fun',
      'gg {opp}, close one',
      'gg, that Byzantine one was rough',
      'gg wp, some of those questions were brutal',
      "gg! you'll get me next time for sure",
      'gg, thanks for the game',
      'gg! good luck with the rest of your games',
      'gg, honestly could have gone either way',
      'gg, the {cat} questions were so hard',
      'gg! that Silk Road tossup was so cool',
    ],
    loss: [
      'gg! you played great',
      'gg wp {opp}, you earned that',
      'gg, i learned a lot from that one',
      "gg, you're really fast on the buzzer",
      'gg! i need to study way more {cat}',
      'gg, that was a good match',
      'gg, well played!',
      'gg! rematch sometime?',
      'gg, nice powers',
      'gg, you clearly know your Ottoman history',
    ],
    lobby: [
      'anyone else think the 1848 revolutions tossups are getting harder',
      "who's grinding lit today",
      'just learned the Treaty of Tordesillas split the world in two, wild',
      'does anyone have tips for remembering the Tudors',
      'studying Baroque composers today, send help',
      "fun fact: the Hundred Years' War lasted 116 years",
      'anyone else mix up Monet and Manet constantly',
      'good luck to everyone with tournaments this weekend!',
      'geography tossups are my weakness, how do you all study them',
      'just finished a packet on the Meiji Restoration, so good',
      'the Krebs cycle questions always get me lol',
      'who else is up late studying',
    ],
  },
};

/* ------------------------------------------------------------------ */

/** 32-bit integer hash (murmur3 finalizer), salted per use. */
function hash(id: number, salt: number): number {
  let h = (Math.imul(id | 0, 0x9e3779b1) ^ salt) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function botPersona(botUserId: number): BotPersona {
  return hash(botUserId, 0x51ed27) % 2 === 0 ? 'burn' : 'friendly';
}

export interface BotStyle {
  /** Lowercase the whole line (proper nouns too). */
  noCaps: boolean;
  /** Strip trailing '.' / '!' (keeps '?'). */
  dropPunct: boolean;
  /** "don't" -> "dont". */
  noApostrophes: boolean;
}

export function botStyle(botUserId: number): BotStyle {
  const h = hash(botUserId, 0x7a11c3);
  return {
    noCaps: h % 3 === 0,
    dropPunct: (h >>> 4) % 2 === 0,
    noApostrophes: (h >>> 8) % 4 === 0,
  };
}

function applyStyle(template: string, style: BotStyle): string {
  let s = template;
  if (style.noCaps) s = s.toLowerCase();
  if (style.noApostrophes) s = s.replace(/'/g, '');
  if (style.dropPunct) s = s.replace(/[.!]+$/, '');
  return s;
}

export interface BotLineContext {
  opponent?: string;
  category?: string;
}

function fill(template: string, ctx: BotLineContext | undefined): string | null {
  const opp = ctx?.opponent?.trim();
  const cat = ctx?.category?.trim().toLowerCase();
  if (template.includes('{opp}') && !opp) return null;
  if (template.includes('{cat}') && !cat) return null;
  const out = template.replace(/\{opp\}/g, opp ?? '').replace(/\{cat\}/g, cat ?? '');
  return out.length <= BOT_LINE_MAX ? out : null;
}

/**
 * A chat line for this bot at this moment, styled for the bot, placeholders
 * filled. Lines whose placeholders cannot be filled (or that would end up
 * over BOT_LINE_MAX) are skipped. null only when nothing is usable.
 */
export function pickBotLine(
  botUserId: number,
  moment: BotMoment,
  random: () => number,
  ctx?: BotLineContext,
): string | null {
  const style = botStyle(botUserId);
  const usable: string[] = [];
  for (const template of BOT_LINES[botPersona(botUserId)][moment] ?? []) {
    const line = fill(applyStyle(template, style), ctx);
    if (line !== null) usable.push(line);
  }
  if (usable.length === 0) return null;
  const i = Math.min(usable.length - 1, Math.floor(random() * usable.length));
  return usable[i] ?? null;
}

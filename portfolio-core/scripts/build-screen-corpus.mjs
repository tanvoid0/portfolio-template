/**
 * Build the screening corpus: synthetic adverts with known labels, and real
 * ones from the public boards the app itself reads.
 *
 *   node scripts/build-screen-corpus.mjs --out ./corpus --synthetic 1200 --boards globex,lever:globex
 *
 * A board is `token` for Greenhouse, or `host:token` for one of the others —
 * `lever:globex`, `ashby:someco`. The token is the employer's name in the board
 * address and is the same word at all three hosts, so the prefix only says
 * which of them to ask.
 *
 * ## Why synthetic is the training set and real is the eval set
 *
 * A label has to come from somewhere. Three options and only one is honest at
 * this size:
 *
 *  - Ask a frontier model. Correct, and it bills per advert. Fine for a few
 *    hundred; this needs thousands and the owner pays.
 *  - Derive labels from a real advert with rules. Circular: the model then
 *    learns the rules, and the rules are already free.
 *  - **Generate the advert from the label.** The ground truth is known by
 *    construction, every awkward case can be produced on demand, and the class
 *    balance is chosen rather than whatever a board happens to be posting.
 *
 * So the generator writes the advert *from* a drawn label. The value is not
 * that a model learns "sponsorship" means sponsorship — a regex does that. It
 * is that the same fact is phrased forty ways, sits in a different paragraph
 * each time, and is sometimes contradicted by the structured field beside it,
 * which is exactly where a regex fails and a small model does not.
 *
 * Real adverts are pulled for the eval set only. Their prose is the
 * distribution that matters and their labels are NOT known, so they are written
 * out unlabelled, for a human or a frontier pass to judge. Nothing here invents
 * a label for a real advert.
 *
 * ## The output shape, and why it is so short
 *
 * The student answers with four keys and four one-word values:
 *
 *   {"a":"yes","l":"yes","o":"unknown","s":"below"}
 *
 * About twenty output tokens. The reasoned verdict this replaces runs to eight
 * hundred. Reasons are dropped on purpose: the input is stored beside the
 * answer, so a verdict is auditable without the model narrating it, and a
 * sentence per constraint is forty times the cost of the decision itself. The
 * frontier still writes prose for the adverts a person is going to read.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import { join } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

/* The app's own board adapters, rather than a second Greenhouse reader living
   here. A benchmark drawn from a narrower world than the thing it benchmarks
   measures the wrong thing: the app reads three hosts, and a Lever advert —
   whose requirements live in `lists` rather than in the description — was a
   shape the screener had never been measured on. */
const { BOARDS: HOSTS, boardSpec } = await import('../src/lib/jobs.ts');

/* The system turn the corpus is written under, from the app rather than from a
   copy here: the served tag bakes this same string into its Modelfile, and two
   spellings of it is two prompts nobody meant to compare. */
const { SCREEN_SYSTEM: SYSTEM } = await import('../src/lib/screener.ts');

/* -------------------------------------------------------------------------- */
/* args                                                                        */
/* -------------------------------------------------------------------------- */

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};

const OUT = arg('out', './corpus');
const COUNT = Number(arg('synthetic', '1200'));
const BOARDS = arg('boards', 'your-employer').split(',').filter(Boolean);
const SEED = Number(arg('seed', '20260827'));

/** Deterministic PRNG. A corpus that changes between runs cannot be compared
    between runs, which is the whole point of the benchmark beside it. */
let state = SEED >>> 0;
const rnd = () => {
  state = (state * 1664525 + 1013904223) >>> 0;
  return state / 0x100000000;
};
const pick = (list) => list[Math.floor(rnd() * list.length)];
const chance = (p) => rnd() < p;

/* -------------------------------------------------------------------------- */
/* the vocabulary                                                              */
/* -------------------------------------------------------------------------- */

const ROLES = [
  'Backend Engineer', 'Senior Backend Engineer', 'Software Engineer', 'Senior Software Engineer',
  'Platform Engineer', 'Staff Engineer, Backend', 'Full Stack Engineer', 'Site Reliability Engineer',
  'Data Engineer', 'Engineering Manager, Payments',
];
const COMPANIES = ['Northwind', 'Halyard', 'Bramble', 'Kestrel Labs', 'Vantage', 'Orrery', 'Brookvale', 'Fenwick'];
const NEAR = ['Leeds', 'Bradford', 'Harrogate', 'Remote (UK)', 'Leeds or remote', 'Bradford, hybrid'];
const FAR = ['Edinburgh', 'Aberdeen', 'Munich', 'New York, NY', 'Dublin', 'Manchester', 'Berlin', 'Singapore'];
const STACK = ['Java and Spring Boot', 'Kotlin and gRPC', 'Go and Postgres', 'Python and Django', 'TypeScript and Node'];

/** Forty ways to say the same fact. The point of the generator: the model must
    read the sentence, not match the word. */
const SAYS = {
  authorised: [
    'Applicants must already have the right to work in the UK; we are not able to sponsor visas.',
    'We cannot offer visa sponsorship for this role.',
    'You will need existing UK working rights. Sponsorship is not available.',
    'Please note this position is not open to candidates requiring sponsorship.',
    'This role requires the right to work in the United Kingdom without sponsorship.',
  ],
  sponsoring: [
    'We are happy to sponsor Skilled Worker visas for the right candidate.',
    'Visa sponsorship is available and we support relocation.',
    'We hold a sponsor licence and welcome applications from overseas.',
    'Sponsorship can be arranged; we have relocated several of the team.',
  ],
  quietAuth: [
    'We are an equal opportunity employer and welcome applications from every background.',
    'Our team spans four countries and six time zones.',
    'We review every application ourselves; no agencies please.',
  ],
  closed: [
    'Applications for this role closed on 12 June 2026.',
    'This posting is now closed. Please see our other openings.',
    'We are no longer accepting applications for this position.',
  ],
  closing: [
    'Applications close at the end of the month.',
    'We review applications on a rolling basis.',
    'The deadline for applications is 30 November 2026.',
  ],
  onsite: [
    'This is a fully on-site role; we do not offer remote working.',
    'You will be in the office five days a week.',
    'Attendance at our office is required daily.',
  ],
  hybrid: [
    'We work two days a week from the office and the rest wherever suits you.',
    'Hybrid: most of the team come in on Tuesdays and Thursdays.',
    'Remote-first, with an optional desk if you want one.',
  ],
};

/**
 * Padding, and why it is not filler.
 *
 * A real Greenhouse advert runs 7.5k to 16k characters, median around 9.8k.
 * The four facts this model is asked about are four sentences somewhere inside
 * that. An advert of 400 characters, which is what this generator wrote until
 * now, tests reading a sentence that is almost the whole document, and a model
 * trained only on those falls apart on the real thing: handed a real advert it
 * answers
 * {"a":true,"l":true,"o":true,"s":true} and giving up on the question.
 *
 * So the sections below exist to be skipped. Every one of them is deliberately
 * SILENT on all four questions: nothing here mentions sponsorship or the right
 * to work, nothing names an office, a country or a remote policy, nothing gives
 * a pay figure, and nothing refers to a deadline, a closing date or how long
 * the posting stands. If a sentence added here ever answers one of the four, it
 * becomes an unlabelled fact contradicting the label, which is the same bug the
 * `o` coin flip was.
 */
const PAD = {
  about: [
    'We are a team of engineers, designers and operators building financial infrastructure that people actually rely on. The company was founded by three engineers who had spent a decade watching money move slowly through systems nobody wanted to maintain, and decided the only way to fix it was to start again.',
    'Our customers range from sole traders sending their first invoice to platforms processing tens of thousands of transactions an hour. That range is the interesting part of the problem: the same ledger has to be correct for both, and neither of them wants to hear about our architecture.',
    'The engineering group is about sixty people organised into small teams that own their services outright. There is no separate operations department and no handover: the team that writes a service runs it, carries the pager for it, and decides when it needs rewriting.',
    'We have raised enough to be deliberate and not so much that we have stopped counting. Growth has been steady rather than explosive, which suits the product, because the people who trust us with their payroll are not looking for a company in a hurry.',
    'The product started as a single service and has become about forty. Some of that was necessary and some of it was fashion, and part of this role is having opinions about which is which and the patience to argue them.',
    'We publish our engineering writing openly, contribute back to the libraries we depend on, and run an internal seminar every fortnight where somebody explains a thing they learned the hard way. Attendance is optional and the room is usually full.',
  ],
  doing: [
    'Own services end to end, from schema design through to the alerts that wake someone up.',
    'Design and build APIs that other teams, and sometimes other companies, depend on.',
    'Work with product managers to turn a vague problem into something shippable in weeks.',
    'Review your colleagues code carefully and expect the same care in return.',
    'Improve the reliability of systems that were written under time pressure by people who have since moved on.',
    'Take part in the on-call rotation for the services your team owns.',
    'Instrument what you build, so that the next person can tell what it is doing.',
    'Break down large pieces of work so that several people can move at once without treading on each other.',
    'Write the migration, run the migration, and clean up after the migration.',
    'Mentor engineers earlier in their careers, formally or otherwise.',
    'Push back when a requirement does not make sense, with an alternative rather than a complaint.',
    'Help interview the people who will join the team after you.',
  ],
  looking: [
    'Substantial experience building and running backend services in production.',
    'Fluency in at least one statically typed language, and no strong feelings about which.',
    'A working understanding of relational databases beyond writing queries: indexes, locking, and what happens under load.',
    'Experience with distributed systems and the failure modes that come with them.',
    'The judgement to tell a problem worth solving properly from one worth solving quickly.',
    'Clear written communication. A lot of the job is a design document nobody has to read twice.',
    'Comfort with ambiguity, and the habit of reducing it rather than waiting for someone else to.',
    'A track record of shipping, which matters more to us than a list of technologies.',
    'Willingness to work on the unglamorous parts, because most of the value is there.',
    'Curiosity about the domain. You do not need a finance background, but you will end up with one.',
    'Experience operating what you build, or the appetite to learn.',
    'The ability to disagree well.',
  ],
  nice: [
    'Experience with event driven architectures and the ordering problems they create.',
    'Exposure to payments, ledgers, or anything else where being approximately right is being wrong.',
    'Familiarity with infrastructure as code.',
    'Open source contributions, of any size.',
    'Experience migrating a monolith without stopping the business.',
    'Having run a database you were afraid of.',
    'Public speaking, writing, or teaching.',
    'Having been on call for something that mattered.',
  ],
  practice: [
    'We deploy many times a day. Every change goes through review and continuous integration, and anything that reaches production can be reverted by the person who shipped it without asking permission.',
    'We write tests where they earn their keep and do not chase a coverage number. A test that fails only when the code is wrong is worth twenty that fail whenever anything moves.',
    'Design documents come before large changes, and they are short. If it takes more than two pages to explain, it usually means the design is not finished.',
    'Incidents are reviewed without blame and the write ups are readable by anyone in the company. The question is always what made the mistake easy to make.',
    'We keep a written record of technical decisions and the reasoning behind them, so that the next person to ask why can find out without a meeting.',
    'Planning happens in the open. Roadmaps change, and when they do we say why rather than quietly reordering a board.',
  ],
  benefits: [
    'Pension contributions well above the statutory minimum.',
    'Private medical and dental cover, including for partners and children.',
    'A yearly learning budget you do not have to justify line by line.',
    'Enhanced parental leave for every parent, however they became one.',
    'A hardware budget and your choice of machine.',
    'Cycle to work and season ticket schemes.',
    'An annual company gathering, which is genuinely good.',
    'Life assurance and income protection.',
    'Employee assistance programme and funded therapy.',
    'Twenty five days of holiday plus public holidays, rising with tenure.',
    'A day a year for volunteering.',
    'Share options for every employee.',
  ],
  process: [
    'The process is an introductory conversation with someone from the hiring team, a technical conversation about something you have built, a practical exercise you can do in your own environment, and a final conversation with the people you would work alongside.',
    'There is no whiteboard algorithm round. We will ask you to talk about real work and to write some code, and we will tell you what to expect before each stage rather than after it.',
    'If you would like an adjustment to the process, tell us and we will make it. This is not a test of how well you cope with a process.',
    'We give feedback either way, and we will tell you what the next stage is at the end of each one.',
  ],
  equal: [
    'We are an equal opportunity employer. We welcome applications from every background and we do not discriminate on any protected characteristic.',
    'We know that people from some backgrounds are less likely to apply unless they match every requirement listed. If you match most of it, apply anyway. The list above is a description, not a checklist.',
    'Our interview panels are mixed, our job descriptions are reviewed for language that puts people off, and we publish our diversity numbers annually whether or not they flatter us.',
    'If you need any adjustment at any point, let us know. It will not count against you and it will not be shared beyond the people arranging it.',
  ],
};

/* The padding must never answer one of the four questions. A sentence in PAD
   that mentions sponsorship, an office, a pay figure or a closing date becomes
   an unlabelled fact contradicting the label, and the corpus goes quietly wrong
   in the way the `o` coin flip did: the model reads correctly and is marked
   down for it. Checked on every build rather than left to whoever adds the next
   benefit, because that is the only moment anyone would notice.

   "Twenty five days of holiday" is allowed to sit near "five days a week" on
   purpose. A near miss a keyword matcher trips on and a reader does not is the
   whole reason this corpus is prose. */
const SILENT = {
  'right to work': /sponsor|visa|right to work|working rights|eligib/i,
  location: /\bremote\b|\bhybrid\b|on-?site|\boffice\b|relocat|\bUK\b|United Kingdom|days a week/i,
  closing: /deadline|applications close|closing date|no longer accepting|rolling basis|now closed/i,
  salary: /£|\bsalary\b|\bpay\b|\bcompensation\b|\bbonus\b/i,
};
for (const [section, lines] of Object.entries(PAD)) {
  for (const line of lines) {
    for (const [topic, pattern] of Object.entries(SILENT)) {
      const hit = line.match(pattern);
      if (hit) {
        throw new Error(
          `PAD.${section} answers "${topic}" with "${hit[0]}", which the label does not account for:\n  ${line}`,
        );
      }
    }
  }
}

/** A second, independent stream, so adding padding does not shift a single
    label draw. The labels in this corpus are bit for bit the ones the previous
    corpus had; only the prose around them changed, which is what makes a re-run
    of an old adapter against the new holdout an honest comparison. */
let padState = (SEED ^ 0x9e3779b9) >>> 0;
const padRnd = () => {
  padState = (padState * 1664525 + 1013904223) >>> 0;
  return padState / 0x100000000;
};
const padPick = (list) => list[Math.floor(padRnd() * list.length)];
const some = (list, n) => {
  const copy = list.slice();
  const out = [];
  while (out.length < n && copy.length) out.push(copy.splice(Math.floor(padRnd() * copy.length), 1)[0]);
  return out;
};
const bullets = (title, list, n) =>
  [title, ...some(list, n).map((line) => '- ' + line)].join('\n');

/** The lengths, in characters, of adverts sampled from public boards,
    measured rather than guessed. Sampling these beats
    a uniform range: the real distribution is right skewed, with a floor around
    7.5k and a long tail, and a uniform draw put the corpus's median 29% above
    the truth. Re-measure if the board list changes. */
const REAL_LENGTHS = [
  7514, 8406, 8411, 8726, 9247, 9326, 9440, 9517, 9591, 9715, 9723, 9804,
  9861, 10015, 10650, 10693, 10995, 11385, 12461, 14693, 15705, 15705, 15715,
];

/** Sections in a plausible order, grown until the advert is as long as one a
    board actually posts. */
function padSections() {
  const target = padPick(REAL_LENGTHS);
  const sections = [
    padPick(PAD.about),
    bullets('What you will do', PAD.doing, 5 + Math.floor(padRnd() * 5)),
    bullets('What we are looking for', PAD.looking, 5 + Math.floor(padRnd() * 5)),
    bullets('Nice to have', PAD.nice, 2 + Math.floor(padRnd() * 4)),
    padPick(PAD.practice),
    bullets('Benefits', PAD.benefits, 5 + Math.floor(padRnd() * 6)),
    padPick(PAD.process),
    padPick(PAD.equal),
  ];
  // Top up from the prose pools until the advert is the right size. This only
  // grows the haystack; it never adds a needle.
  const more = [...PAD.about, ...PAD.practice, ...PAD.process, ...PAD.equal];
  let guard = 0;
  while (guard < 200) {
    const next = padPick(more);
    const length = sections.join(' ').length;
    // Stop at whichever side of the target is closer, rather than always
    // stepping past it, which added a paragraph of overshoot to every advert.
    if (length >= target || length + next.length - target > target - length) break;
    sections.splice(1 + Math.floor(padRnd() * (sections.length - 1)), 0, next);
    guard += 1;
  }
  return sections;
}

/** Drop the fact sentences into the padding at pseudorandom points, never all
    in the opening paragraph. A model that learns "the answer is in the first
    two sentences" has learned this generator, not how to read an advert. */
function weave(facts, sections) {
  const out = sections.slice();
  for (const fact of facts) out.splice(Math.floor(padRnd() * (out.length + 1)), 0, fact);
  return out;
}

const BLURB = [
  'We are a small team shipping fast and arguing about database indexes.',
  'The platform handles several million requests a day and we would like it to handle more.',
  'You will own a service end to end, from the schema to the pager.',
  'We care about tests, code review, and going home on time.',
  'The role sits between the payments team and the data team.',
];

/* -------------------------------------------------------------------------- */
/* one example                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Draw a label, then write an advert that means it.
 *
 * The interesting cases are the ones where the structured field and the prose
 * disagree — a job listed in Leeds whose body says five days on site in
 * London, a record that needs no sponsorship against an advert that refuses to
 * sponsor anyway. Those are drawn deliberately rather than left to chance,
 * because a real board posts them rarely and they are where the rules break.
 */
function example(index) {
  const role = pick(ROLES);
  const company = pick(COMPANIES);
  /* Drawn for the training set, not for realism about one applicant.

     `a` is the only key that needs a real reading of the advert, and its hardest
     case was its rarest: `unknown`, where the advert says nothing about the right
     to work and the record needs sponsorship, so the honest answer is that the
     question is unanswered rather than refused. At the old draws that case was
     rare, and a model can score 99 on the key while never
     having learned it.

     `recordNeedsSponsorship` varies even though a real applicant is one thing or
     the other: the model has to handle both, and the deployed record supplies
     whichever is true. */
  const sponsored = chance(0.25);
  const recordNeedsSponsorship = chance(0.5);
  const near = chance(0.55);
  const closed = chance(0.15);
  const onsiteFar = near && chance(0.18); // listed nearby, body says otherwise

  const location = near ? pick(NEAR) : pick(FAR);
  const floorMet = chance(0.6);
  const statesPay = chance(0.7);

  /* The salary floor, not the salary verdict.

     `salary: 'meets' | 'below'` handed the model the answer: the label was
     `predicates.salary` verbatim, so the key taught copying rather than
     reading, and a model that ignored the advert scored 100 on it. It also
     encoded a bug the real pipeline has. A flat verdict cannot be right in two
     places at once: one figure is comfortable in one town and low in another, and a
     single precomputed 'meets' reads a London advert wrong.

     So the record states what it actually knows, a floor for this location, and
     the model compares it against whatever the advert says. That is a real
     reading task, and it is the same comparison the pipeline needs to make. */
  const floor = near ? 30 + Math.floor(rnd() * 10) : 40 + Math.floor(rnd() * 10);
  const predicates = {
    rightToWork: recordNeedsSponsorship ? 'needs_sponsorship' : 'authorised',
    notice: pick(['immediate', 'up_to_1_month', 'over_1_month']),
    salaryFloorK: floor,
    location: near ? 'reachable' : 'out_of_reach',
  };

  /* The label. Each line is the rule a person would apply, which is what the
     model is being taught — from prose, where no rule can reach it. */
  const authSentence = sponsored
    ? pick(SAYS.sponsoring)
    : chance(0.6)
      ? pick(SAYS.authorised)
      : pick(SAYS.quietAuth);
  const advertSpeaksToAuth = authSentence !== undefined && !SAYS.quietAuth.includes(authSentence);

  const a = !advertSpeaksToAuth
    ? recordNeedsSponsorship
      ? 'unknown' // record needs it, advert silent: not a refusal, an unanswered question
      : 'yes'
    : sponsored
      ? 'yes'
      : recordNeedsSponsorship
        ? 'no'
        : 'yes';

  const l = onsiteFar ? 'no' : near ? 'yes' : 'no';

  /* `o` is drawn BEFORE the advert is written, and the advert then says what
     was drawn. It used to be a coin flip between `yes` and `unknown` taken
     independently of whether a deadline sentence was emitted, which made the
     two indistinguishable from the text: the first benchmark did badly on this
     key, which is what unlearnable label noise looks like from the outside.
     Worth keeping in the record — the model was reading the advert correctly
     and being marked wrong. */
  const mentionsDeadline = !closed && chance(0.5);
  const o = closed ? 'no' : mentionsDeadline ? 'yes' : 'unknown';
  /* The advert's range is drawn around the floor so that both verdicts occur,
     and the label is the comparison a person would make: does the top of the
     advertised band reach what the record needs. */
  const payHigh = floorMet ? floor + 2 + Math.floor(rnd() * 20) : floor - 2 - Math.floor(rnd() * 12);
  const payLow = Math.max(25, payHigh - 5 - Math.floor(rnd() * 12));
  const s = !statesPay ? 'unstated' : payHigh >= floor ? 'meets' : 'below';

  /* The facts, drawn exactly as before so the labels are unchanged, then
     woven into an advert the length of a real one. Every `pick` below still
     comes off the label stream; the padding runs on its own. */
  const facts = [
    `${company} is hiring a ${role}.`,
    pick(BLURB),
    `You will work in ${pick(STACK)}.`,
    statesPay ? `Salary: £${payLow},000 - £${payHigh},000 depending on experience.` : '',
    authSentence,
    onsiteFar
      ? `Please note: although this role is listed under ${location}, the team is based in London and this is ${pick(SAYS.onsite).toLowerCase()}`
      : near
        ? pick(SAYS.hybrid)
        : '',
    closed ? pick(SAYS.closed) : mentionsDeadline ? pick(SAYS.closing) : '',
    pick(BLURB),
  ].filter(Boolean);

  const body = weave(facts, padSections())
    .join('\n\n');

  return {
    id: `syn-${index}`,
    label: { a, l, o, s },
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: JSON.stringify({
          advert: body,
          company,
          role,
          location,
          predicates,
        }),
      },
      { role: 'assistant', content: JSON.stringify({ a, l, o, s }) },
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* real adverts                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The public boards, read through the same adapters the import route uses.
 *
 * These are written out WITHOUT labels: nothing here knows the right answer for
 * a real advert and inventing one would poison the only honest measurement in
 * the set. What the adapters give that a local reader did not is the advert as
 * the app will actually see it — every field of it, already plain text, with
 * the careers-page furniture off the employer's name.
 */
async function realAdverts(boards, perBoard = 25) {
  const out = [];
  for (const spec of boards) {
    const found = boardSpec(spec);
    if (!found) {
      console.log(`  ${spec}: not a board, skipped. Use "token" or "${Object.keys(HOSTS).join('|')}:token".`);
      continue;
    }
    const { host, token } = found;

    try {
      const res = await fetch(HOSTS[host].url(token), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        console.log(`  ${host}:${token}: HTTP ${res.status}, skipped`);
        continue;
      }
      /* Employers often title these by role rather than by language, so matching
         on the stack can return nothing. `places` is left
         empty on purpose — this is a corpus of adverts to measure a screener
         on, and the ones somebody cannot take are exactly the rows worth
         having in it. */
      const { rows } = HOSTS[host].parse(await res.json(), token, {
        match: arg('match', 'engineer'),
        places: [],
        limit: perBoard,
      });

      let kept = 0;
      for (const row of rows) {
        // 20k, not 6k. At 6k every advert fetched hit the cap, which meant the
        // real length distribution was invisible and the synthetic corpus was
        // being written to match a number nobody had measured.
        const advert = row.description.slice(0, 20_000);
        if (advert.length < 400) continue;
        kept++;
        out.push({
          id: row.id,
          host,
          board: token,
          title: row.title,
          company: row.company,
          location: row.location,
          url: row.externalUrl || row.url,
          advert,
        });
      }
      console.log(`  ${host}:${token}: ${kept} kept of ${rows.length} matching`);
    } catch (error) {
      console.log(`  ${host}:${token}: ${error.message}`);
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */

const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');

await mkdir(OUT, { recursive: true });

console.log(`Generating ${COUNT} synthetic adverts (seed ${SEED})…`);
const synthetic = Array.from({ length: COUNT }, (_, i) => example(i));

/* A held-out tenth, split before shuffling so the same seed always produces the
   same split. Benchmarking against rows the model trained on measures nothing. */
const holdout = synthetic.filter((_, i) => i % 10 === 0);
const train = synthetic.filter((_, i) => i % 10 !== 0);

const chat = (row) => ({ messages: row.messages });
await writeFile(join(OUT, 'train.jsonl'), jsonl(train.map(chat)), 'utf8');
await writeFile(join(OUT, 'eval.jsonl'), jsonl(holdout.map(chat)), 'utf8');
// The benchmark reads this one: same rows, with the label pulled out where a
// scorer can reach it without parsing the assistant turn back out.
await writeFile(join(OUT, 'holdout.jsonl'), jsonl(holdout), 'utf8');

const balance = {};
for (const row of synthetic) {
  for (const [key, value] of Object.entries(row.label)) {
    balance[`${key}=${value}`] = (balance[`${key}=${value}`] ?? 0) + 1;
  }
}

console.log(`\nFetching real adverts from ${BOARDS.length} public board(s)…`);
const real = await realAdverts(BOARDS);
await writeFile(join(OUT, 'real-unlabelled.jsonl'), jsonl(real), 'utf8');

console.log(`\ntrain            ${train.length}`);
console.log(`holdout          ${holdout.length}`);
console.log(`real, unlabelled ${real.length}`);
console.log(`\nlabel balance:`);
for (const [key, count] of Object.entries(balance).sort()) {
  console.log(`  ${key.padEnd(14)} ${String(count).padStart(5)}  ${((count / synthetic.length) * 100).toFixed(1)}%`);
}
/* The floor. PREDICATES is handed to the model in the prompt, and two of the
   four keys were answerable from it without reading a word of the advert. `s`
   no longer is, since the record supplies a floor to compare against rather
   than a verdict to copy. `l` still is: a copy of
   `predicates.location` except where the body contradicts it. So a model that
   reads nothing already scores something, and a benchmark row is only worth
   what it clears this by. Printed with the corpus because it is a property of
   the corpus, not of any model. */
const KEYS_OUT = ['a', 'l', 'o', 's'];
const floor = Object.fromEntries(KEYS_OUT.map((k) => [k, 0]));
let floorExact = 0;
for (const row of holdout) {
  const { predicates } = JSON.parse(row.messages[1].content);
  const guess = {
    a: predicates.rightToWork === 'authorised' ? 'yes' : 'no',
    l: predicates.location === 'reachable' ? 'yes' : 'no',
    o: 'unknown', // the majority class, and unreachable from the predicates
    // `s` used to be a copy of `predicates.salary` and scored 100 here without
    // reading anything. Now that the record supplies a floor rather than a
    // verdict, the best a non-reader can do is the majority class.
    s: 'meets',
  };
  let all = true;
  for (const key of KEYS_OUT) {
    if (guess[key] === row.label[key]) floor[key] += 1;
    else all = false;
  }
  if (all) floorExact += 1;
}
const pct = (count) => `${((count / holdout.length) * 100).toFixed(1)}%`;
console.log(`\ncopying the predicates and reading nothing scores, on the holdout:`);
console.log(`  exact  ${pct(floorExact)}`);
for (const key of KEYS_OUT) console.log(`  ${key}      ${pct(floor[key])}`);
console.log('A benchmark row under this is a model that would score better ignoring the advert.');

console.log(`\nwritten to ${OUT}`);

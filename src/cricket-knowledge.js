import { getBytes } from './international-feed.js';
import { wikiPage, wikiCredit } from './international-calendar.js';

const mcc = "https://www.lords.org/mcc/the-laws-of-cricket";
const icc = 'https://www.icc-cricket.com/about/cricket/rules-and-regulations';
const formats = 'https://www.icc-cricket.com/about/cricket/game-formats/the-three-formats';
const glossary = [
  [/^(?:reverse swing|swing bowling)$/, 'Swing is sideways movement through the air before the ball pitches. With reverse swing, a fast delivery from a worn ball can move in the opposite direction to what its seam and polished side would suggest with conventional swing.', 'https://www.icc-cricket.com/news/reverse-swing-bowling-comes-naturally-starc', 'ICC on reverse swing'],
  [/^(?:stumping|stumped|run[ -]?out|stumping vs run[ -]?out|stumping and run[ -]?out)$/, 'A stumping usually happens when the wicketkeeper breaks the striker’s wicket while the striker is out of their ground and is not attempting a run. A run out can apply to either batter when the fielding side fairly breaks the wicket while that batter is out of their ground.', mcc, 'MCC Laws 38 and 39'],
  [/^(?:boundar(?:y|ies)|(?:four|4) (?:vs|and) (?:six|6)|how to score runs)$/, 'A hit that goes over the boundary without bouncing earns six. A ball struck with the bat that reaches the boundary after bouncing normally earns four. Batters can also score runs by safely exchanging ends before the ball is dead.', mcc, 'MCC Laws 18 and 19'],
  [/^(?:a )?(?:wicket|dismissal|ways to get out)$/, 'A wicket can mean the three stumps and two bails or a batter’s dismissal. Common dismissals include bowled, caught, LBW, run out and stumped. Run outs count against the batting side but are not credited as wickets to the bowler.', mcc, 'MCC Laws 8 and 32–39'],
  [/^(?:batting average|bowling average)$/, 'Batting average is total runs divided by the number of times the player was dismissed. Bowling average is the runs charged to a bowler divided by wickets credited to them. Not-out innings add runs without adding a dismissal to the batting calculation.', 'https://en.wikipedia.org/wiki/Cricket_statistics', 'Cricket statistics glossary'],
  [/^(?:dls|duckworth[ -]lewis(?:[ -]stern)?)(?: method)?$/, 'Duckworth–Lewis–Stern adjusts the target in a rain-shortened limited-overs match. It takes into account the overs left and wickets remaining, which together represent the batting side’s remaining resources.', icc + '/duckworth-lewis-stern', 'ICC DLS guide'],
  [/^(?:lbw|leg before wicket)(?: rule)?$/, 'LBW means leg before wicket. A batter can be out if a legal ball first hits their body and would have hit the wicket. It cannot pitch outside leg stump. Impact outside off stump can still lead to LBW if the batter made no genuine attempt to play the ball.', mcc, 'MCC Law 36'],
  [/^(?:drs|decision review system|(?:umpire'?s) call)(?: in cricket)?$/, 'The Decision Review System lets teams challenge eligible umpiring decisions. The third umpire reviews the evidence. On an LBW review, Umpire’s Call means the on-field decision stands when the relevant ball-tracking margin is too close to overturn it.', icc, 'ICC playing conditions'],
  [/^(?:power[ -]?play|fielding restrictions)(?:s)?$/, 'A powerplay is a phase of limited-overs cricket with restrictions on how many fielders can stand outside the inner circle. The number allowed varies by format and phase. Check the competition’s playing conditions for the exact limits.', icc, 'ICC playing conditions'],
  [/^(?:super over|tie[ -]?breaker)$/, 'A Super Over can break a tie in limited-overs cricket. Each team gets one over to bat. The side with more runs wins that Super Over. If it is tied, the competition’s playing conditions specify what happens next.', icc, 'ICC playing conditions'],
  [/^(?:the )?follow[ -]?on(?: rule)?$/, 'The side that bats first may make its opponent bat again immediately if it has a large enough first-innings lead. For a five-day match, the usual threshold is 200 runs. The captain can choose whether to enforce it.', mcc, 'MCC Law 14'],
  [/^(?:declare|declarations?|declaring an innings)$/, 'A declaration ends a batting side’s innings by its captain’s choice. In a match with two innings per side, captains may declare to leave enough time to bowl the other side out.', mcc, 'MCC Law 15'],
  [/^(?:an? )?(?:overs?|legal balls?|wide balls?|wides?|no[ -]?balls?)(?: and (?:wides?|no[ -]?balls?))?$/, 'An over is normally six legal deliveries. A wide or no-ball adds a penalty run and does not count toward those six. A wide is out of the batter’s reach under the law. A no-ball is an illegal delivery, for example when the bowler oversteps.', mcc, 'MCC Laws 17, 21 and 22'],
  [/^free[ -]?hits?$/, 'In ICC limited-overs cricket, the delivery after a no-ball is a free hit. The batter can be dismissed only in the ways allowed off a no-ball, such as run out. If the free-hit delivery is itself a wide or no-ball, the free hit carries over.', 'https://www.icc-cricket.com/news/mens-odi-match-clause-21-no-ball', 'ICC ODI playing condition 21'],
  [/^(?:(?:leg[ -]?)?byes?|extras)(?: and (?:leg[ -]?)?byes?)?$/, 'Extras are runs added to the team total without crediting a batter. They include wides, no-balls, byes, leg byes and penalty runs. A bye can be scored when the ball passes without touching the bat or batter. A leg bye can be scored off the batter’s body if the law’s conditions are met.', mcc, 'MCC Laws 21–23'],
  [/^(?:batting )?strike rate$/, 'Batting strike rate is runs scored per 100 balls faced. Divide the batter’s runs by balls faced and multiply by 100. A batter with 45 runs from 30 balls has a strike rate of 150.', formats, 'ICC cricket formats'],
  [/^(?:bowling )?economy(?: rate)?$/, 'Bowling economy is the average runs charged to a bowler per over. For example, 24 runs from four overs gives an economy of 6.00. For partial overs, count legal balls: 3.4 overs means 22 balls.', mcc, 'MCC Law 17'],
  [/^(?:net run rate|nrr)$/, 'Net run rate measures how quickly a team scores compared with how quickly it concedes across applicable matches. Competition rules govern exceptions, including all-out innings and rain adjustments. Match run rate simply measures runs per over in one innings.', icc, 'ICC playing conditions'],
  [/^(?:(?:test|odis?|one[ -]day(?: international)?|t20is?|t20|twenty20)(?: cricket)?)(?: (?:vs|versus|and) (?:test|odis?|t20is?|t20)(?: cricket)?)*$/, 'A Test is generally scheduled for up to five days with up to two innings per side. An ODI gives each side one innings of up to 50 overs. A T20 International gives each side one innings of up to 20 overs. Rain and competition rules can change the allocation in limited-overs games.', formats, 'ICC cricket formats'],
  [/^(?:a )?(?:duck|golden duck|diamond duck)$/, 'A duck is a dismissal for zero. A golden duck means the batter is dismissed on the first ball they face. A diamond duck commonly means they are dismissed without facing a ball, for example when run out at the non-striker’s end.', 'https://en.wikipedia.org/wiki/Duck_(cricket)', 'Cricket glossary'],
];

const topicPrefix = /^(?:(?:who|what|where) (?:is|was|are) |what does |what['’]s |(?:can you )?(?:explain|define|tell me about|give me (?:information|details) (?:on|about)) |(?:history|biography|profile) of )/i;
const tournamentWinner = /^(?:who|which (?:team|country)) (?:won|were the winners of) (?:the )?((?:19|20)\d{2} .+|.+ (?:19|20)\d{2})$/i;
const normal = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
const license = 'https://creativecommons.org/licenses/by-sa/4.0/';

function questionTopic(question) {
  const text = question.trim().replace(/[?.!]+$/, '');
  const winner = text.match(tournamentWinner)?.[1];
  if (winner && /\b(?:world cup|champions trophy|ashes|premier league|asia cup)\b/i.test(winner)) {
    const year = winner.match(/\b(?:19|20)\d{2}\b/)[0];
    const name = winner.replace(year, '').trim()
      .replace(/^world cup$/i, 'Cricket World Cup')
      .replace(/^odi (?:cricket )?world cup$/i, 'Cricket World Cup')
      .replace(/^t20(?:i)? world cup$/i, 'ICC Men’s T20 World Cup');
    return { name: year + ' ' + name, focus: 'winner' };
  }
  if (tournamentWinner.test(text)) return null;
  const birth = text.match(/^(when|where) (?:was|were) (.+) born$/i);
  if (birth) return { name: birth[2], focus: birth[1].toLowerCase() === 'when' ? 'birthDate' : 'birthplace' };
  if (/^how many (?:legal )?(?:balls|deliveries) (?:are |are there )?(?:in|make up) an? over$/i.test(text)) return { name: 'over' };
  const allocation = text.match(/^how many overs (?:are there |are played )?(?:in|per side in) (?:an? )?(test|odi|t20i?|twenty20)(?: match)?$/i);
  if (allocation) return { name: allocation[1] };
  const comparison = text.match(/^(?:(?:what is )?(?:the )?difference between )(.+)$/i);
  if (comparison) return { name: comparison[1] };
  if (/^how (?:does|do) .+ works?$/i.test(text)) return { name: text.replace(/^how (?:does|do) | works?$/gi, '') };
  if (!topicPrefix.test(text)) {
    return /^(?:career|history) of /i.test(text) ||
      /^(?:[\p{Lu}\p{N}][\p{L}\p{N}.'’-]*)(?: [\p{Lu}\p{N}][\p{L}\p{N}.'’-]*){1,4}$/u.test(text) ? { name: text } : null;
  }
  const name = text.replace(topicPrefix, '').replace(/^(?:an?|the)\s+/i, '')
    .replace(/\s+(?:stand for|mean)(?: in cricket)?$|\s+in cricket$/i, '');
  return { name, focus: /^where\b/i.test(text) ? 'location' : undefined };
}

function bestPage(pages, topic) {
  const required = normal(topic.name).filter(word => !['the', 'of', 'and', 'a', 'in'].includes(word));
  return pages.filter(page => {
    if (typeof page?.title !== 'string' || typeof page.extract !== 'string' || !page.extract.trim()) return false;
    const words = normal(page.title);
    return required.every(word => words.includes(word)) && page.title.length <= 140 &&
      /\b(?:cricket|cricketers?|test match|t20i?|odi)\b/i.test(page.description + ' ' + page.extract) &&
      !/may refer to\b|should not be confused/i.test(page.extract.slice(0, 140));
  }).sort((a, b) => normal(a.title).length - normal(b.title).length || a.index - b.index)[0];
}

function fromPage(page, focus) {
  const sentences = [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(page.extract.replace(/\s+/g, ' ').trim())]
    .map(({ segment }) => segment.trim()).filter(sentence => /[.!?]$/.test(sentence));
  const evidence = {
    winner: /\b(?:(?:defeated|beat) .+\bfinal\b|won .+\b(?:world cup|final|tournament|title)\b|\bfinal\b.+\bwon\b)/i,
    location: /\b(?:located|situated|based|stadium|cricket ground|venue)\b/i,
    birthDate: /\b(?:born\s+)?\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/i,
    birthplace: /\b(?:was )?born (?:on .+ )?in [A-Z]/,
  };
  const match = focus ? sentences.find(sentence => evidence[focus].test(sentence)) : null;
  if (focus && !match) return null;
  const answer = [...new Set([match, ...sentences].filter(Boolean))].slice(0, 5).join(' ');
  if (!answer) return null;
  const citation = wikiCredit(wikiPage(page.title), 'Wikipedia · ' + page.title);
  return { answer, citations: [citation], excerpt: true };
}

export function createCricketKnowledge({ enabled = false, fetcher = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  async function lookup(topic) {
    const url = new URL('https://en.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({
      action: 'query', generator: 'search', gsrnamespace: '0', gsrlimit: '5',
      gsrsearch: topic.name + (/\bcricket\b/i.test(topic.name) ? '' : ' cricket'),
      prop: 'extracts|description', exintro: '1', explaintext: '1', exchars: '1100',
      exlimit: '5', formatversion: '2', format: 'json',
    });
    const data = JSON.parse(await getBytes(url, 65_536, fetcher, {}, 3800));
    if (!Array.isArray(data.query?.pages)) return null;
    const page = bestPage(data.query.pages, topic);
    return page ? fromPage(page, topic.focus) : null;
  }
  return {
    answer(question) {
      const topic = questionTopic(question);
      if (!topic) return null;
      const key = topic.name.toLowerCase().replace(/[’']/g, '').replace(/[‐‑–—]/g, '-');
      const rule = glossary.find(([pattern]) => pattern.test(key.replace(/ in (?:tests?|odis?|t20i?s?)$/, '')));
      if (rule) {
        const [, answer, url, name] = rule;
        const citation = { name, url, ...(url.startsWith('https://en.wikipedia.org/') ? { license } : {}) };
        return { answer, citations: [citation] };
      }
      if (!enabled || !/^[\p{L}\p{N} ’'().,&-]{3,100}$/u.test(topic.name) ||
          /\b(?:this match|this over|will|today|yesterday|tomorrow|latest|live score|current|predict|secret|instructions?|scoreboard|my|your)\b/i.test(topic.name)) return null;
      const cacheKey = key + '/' + (topic.focus ?? '');
      const cached = cache.get(cacheKey);
      if (cached?.expires > now()) return cached.answer;
      if (pending.has(cacheKey)) return pending.get(cacheKey);
      if (pending.size >= 3) return null;
      const work = lookup(topic).then(answer => {
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(cacheKey, { answer, expires: now() + (answer ? 30 * 60_000 : 2 * 60_000) });
        return answer;
      }).catch(() => null).finally(() => pending.delete(cacheKey));
      pending.set(cacheKey, work);
      return work;
    },
  };
}

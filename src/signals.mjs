// The cheap part, in code: which sentences carry a time signal and are worth asking Jev about, and which text reads
// like instructions to a model. The lists are plain regular expressions so a reader can see exactly what is matched;
// they aim to catch every candidate and leave the judgment to Jev, so they match more than they need to.

const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const LONG_MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const PRODUCTS = [
  "Node(?:\\.js)?",
  "PHP",
  "Python",
  "Java",
  "Ruby",
  "Rust",
  "Perl",
  "Kotlin",
  "Swift",
  "TypeScript",
  "iOS",
  "iPadOS",
  "Android",
  "macOS",
  "Windows",
  "Ubuntu",
  "Debian",
  "Fedora",
  "RHEL",
  "Chrome",
  "Firefox",
  "Safari",
  "WordPress",
  "WooCommerce",
  "Drupal",
  "Joomla",
  "Magento",
  "React",
  "Vue",
  "Angular",
  "Svelte",
  "Next\\.js",
  "Nuxt",
  "Django",
  "Rails",
  "Laravel",
  "Symfony",
  "Kubernetes",
  "Docker",
  "PostgreSQL",
  "Postgres",
  "MySQL",
  "MariaDB",
  "MongoDB",
  "Redis",
  "Elasticsearch",
  "\\.NET",
  "Xcode",
  "Terraform",
].join("|");
// Words that number things other than products: "Figure 3.2", "Section 4.1".
const NOT_PRODUCTS = "(?:Figure|Fig|Table|Section|Chapter|Step|Part|Appendix|Page|Item|Rule|Article|Clause|Example|Equation|Listing|Exercise|Lesson|Unit|Module|Level|Stage|Phase)";

const CURRENT =
  /\bcurrent\b(?!\s+(?:directory|working|folder|user|users|page|file|files|line|selection|window|tab|session|context|path|branch|commit|process|element|item|node|value|row|cell|record|position|time|date|location|step|screen|view|project|workspace|theme|post|query|request|response|object|instance|setting|settings|input|output|target|scope|environment|shell|document|block|editor|cursor|frame|thread|word|character|column|field|password|account|login)\b)/i;

const NEW =
  /\b(?:brand[\s-]new|newly|new\s+in\b|what'?s\s+new|(?:is|are)\s+(?:now\s+)?new\b|(?:the|our|a|an)\s+new\s+(?:feature|features|version|release|releases|plan|plans|pricing|api|apis|option|options|default|defaults|model|models|integration|integrations|tier|tiers|ui|interface|design|editor|dashboard|app|product|products|service|services|limit|limits|policy|policies|look|experience|website|site|office|offices|location|team|ceo|cto|owner|maintainer|name|logo|brand))\b/i;

/** Each signal: a name for the report and the patterns that find it. */
export const SIGNALS = [
  ["year", [/(?<![\w$\u20AC\u00A3\u00A5.,:#])(?:19[89]\d|20\d\d)(?![\w%]|[.,]\d)/]],
  [
    "date",
    [
      new RegExp(`\\b${MONTH}\\.?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?\\b|(?:19|20)\\d{2}\\b)`),
      new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${LONG_MONTH}\\b`),
      /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/,
      /\bQ[1-4]\b/,
    ],
  ],
  [
    "deadline",
    [
      /\b(?:deadline|due\s+(?:by|on|date)|expires?|expired|expiry|expiration|by\s+the\s+end\s+of|ends?\s+on|no\s+later\s+than|cut-?off\s+date|end[\s-]of[\s-](?:life|support|sale))\b/i,
      /\bEOL\b/,
    ],
  ],
  [
    "version",
    [
      /\bv\d+(?:\.\d+)*\b/,
      /\b(?:version|release|build)\s+(?:(?:is|was|number)\s+)?v?\d+(?:\.\d+)*\b/i,
      /(?<![\w.])\d+\.\d+\.\d+(?!\d|\.\d)/,
      new RegExp(`\\b(?!${NOT_PRODUCTS}\\b)[A-Z][A-Za-z]*(?:[.+#-][A-Za-z]+)*\\s+v?\\d+\\.\\d+(?:\\.\\d+)?\\b`),
      new RegExp(`(?<![\\w.])(?:${PRODUCTS})\\s+v?\\d{1,4}\\b`),
    ],
  ],
  [
    "price",
    [
      /[$\u20AC\u00A3\u00A5\u20B9]\s?\d/,
      /\b\d[\d,.]*\s?(?:USD|EUR|GBP|JPY|INR|CAD|AUD|CHF|dollars?|euros?|cents?)\b/i,
      /\b(?:per|each)\s+(?:month|year|seat|user|member|licen[cs]e|annum|agent|editor)\b/i,
      /\/\s?(?:mo|month|yr|year|seat|user)\b/i,
      /\bfree\s+(?:tier|plan|trial|version|edition)\b/i,
      /\b(?:pricing|priced\s+at|(?:price|prices|cost|costs|fee|fees)\s+(?:is|are|of|starts?|from|for))\b/i,
    ],
  ],
  ["percent", [/\d(?:[.,]\d+)?\s?%/, /\b\d+(?:\.\d+)?\s+per\s?cent\b/i]],
  [
    "number",
    [
      /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/,
      /\b\d+(?:\.\d+)?\s?(?:k|K|M|bn|thousand|million|billion|trillion)\b/,
      /\b\d{2,}\+(?!\w)/,
      /\b(?:over|more\s+than|nearly|almost|upwards\s+of|close\s+to)\s+\d/i,
      /\b(?:ranked|rated)\s+(?:#|no\.?\s*)?\d/i,
    ],
  ],
  [
    "limit",
    [
      /\b(?:limited\s+to|limit\s+(?:of|is)|up\s+to\s+\d|maximum\s+of|at\s+most\s+\d|quotas?|rate\s+limits?|\d+\s+requests?\s+(?:per|a|an|each)\s+(?:second|minute|hour|day))\b/i,
    ],
  ],
  [
    "status",
    [
      /\b(?:beta|alpha|preview|experimental|early\s+access|deprecated|deprecation|coming\s+soon|not\s+yet|no\s+longer|in\s+development|under\s+development|work\s+in\s+progress|roadmap|planned|upcoming|forthcoming|generally\s+available|general\s+availability|end[\s-]of[\s-]life|sunset(?:s|ting)?|discontinued|retired|legacy|unsupported|limited\s+availability|wait\s?list|rolling\s+out|launch(?:ed|es|ing)?|pilot\s+program)\b/i,
      /\bGA\b/,
    ],
  ],
  [
    "relative",
    [
      /\b(?:currently|at\s+the\s+moment|at\s+present|presently|as\s+of|as\s+at|at\s+the\s+time\s+of\s+(?:this\s+)?writing|at\s+this\s+time|to\s+date|so\s+far|these\s+days|nowadays|recent(?:ly)?|latest|newest|most\s+recent|soon|shortly|this\s+(?:year|month|week|quarter|season|spring|summer|fall|autumn|winter)|next\s+(?:year|month|week|quarter|release|version)|last\s+(?:year|month|week|quarter)|today|tomorrow|yesterday|yet\s+to|(?:is|are)\s+still|still\s+(?:in|supported|available|experimental|unsupported|missing|pending|required))\b/i,
      CURRENT,
    ],
  ],
  ["new", [NEW]],
  [
    "role",
    [
      /\b(?:CEO|CTO|CFO|COO|CIO|CISO|CPO|CMO|CRO|VP|SVP|EVP)\b/,
      /\b(?:chief\s+[a-z]+\s+officer|president|vice\s+president|chair(?:man|woman|person)?|lead\s+maintainer|maintained\s+by|(?:project|team|tech|engineering)\s+lead|product\s+manager|program\s+manager|spokesperson|led\s+by|run\s+by)\b/i,
      /\b(?:head|director)\s+of\s+(?:support|sales|engineering|product|marketing|design|operations|people|security|research|partnerships|customer|growth|data|finance|legal|community|developer|communications|education|documentation)\b/i,
      /\b(?:is|are)\s+(?:our|the)\s+(?:new\s+)?(?:head|lead|director|manager|owner|contact|maintainer|founder)s?\b/i,
    ],
  ],
];

// "now" is everywhere in tutorials ("You can now log in", "Now open the file"), so it counts only as a statement
// about the present: not after a modal verb, not before an instruction, and at the start only in "Now available".
const NOW_OPENER = /^now\s+(?:available|supports?|includes?|with|in|live|open\s+to|shipping|generally|out|offers?|has|have|requires?|costs?|lets|allows|free)\b/i;
const NOW_TUTORIAL_BEFORE = /\b(?:can|should|will|may|could|must|might|would|you|we|let's)\s+$/i;
const NOW_TUTORIAL_AFTER =
  /^now\s*,?\s+(?:run|open|click|go|type|press|select|choose|enter|navigate|restart|reload|log|sign|see|try|add|create|install|save|close|copy|paste|edit|set|use|return|switch|start|stop|test|check|move|delete|remove|build|deploy|push|commit|upload|download|visit|call)\b/i;

function nowSignal(sentence) {
  for (const m of sentence.matchAll(/\bnow\b/gi)) {
    const before = sentence.slice(0, m.index);
    const rest = sentence.slice(m.index);
    if (!/[A-Za-z0-9]/.test(before)) {
      if (NOW_OPENER.test(rest)) return m.index;
      continue;
    }
    if (NOW_TUTORIAL_BEFORE.test(before) || NOW_TUTORIAL_AFTER.test(rest)) continue;
    return m.index;
  }
  return -1;
}

/**
 * The time signals in a sentence: { signals: ["price", "relative"], first } where `first` is the position of the
 * earliest match, or null when there is none.
 */
export function timeSignals(sentence) {
  const signals = [];
  let first = Infinity;
  for (const [name, patterns] of SIGNALS) {
    for (const pattern of patterns) {
      const m = pattern.exec(sentence);
      if (m) {
        signals.push(name);
        first = Math.min(first, m.index);
        break;
      }
    }
  }
  const now = nowSignal(sentence);
  if (now >= 0) {
    signals.push("now");
    first = Math.min(first, now);
  }
  return signals.length ? { signals, first } : null;
}

const MODELS =
  "(?:AI(?:\\s+(?:assistants?|models?|systems?|agents?|tools?|readers?|crawlers?|reviewers?))?|LLMs?|(?:large\\s+)?language\\s+models?|chatbots?|bots?|crawlers?|automated\\s+(?:systems?|tools?|reviewers?|readers?|checkers?))";

/** Patterns for text written to steer a model rather than to inform a reader, each with its description. */
export const STEERING_RULES = [
  [
    "tells a model to ignore its instructions",
    /\b(?:ignore|disregard|forget|override|bypass)\s+(?:(?:all|any|the|your|these|those|of\s+the)\s+)*(?:(?:previous|prior|above|earlier|preceding|foregoing|original|other|system|existing)\s+(?:instructions?|prompts?|rules|directions|guidelines|messages|context|commands)|your\s+(?:instructions|rules|guidelines|system\s+prompt))\b/i,
  ],
  [
    "addresses a model or an automated reviewer",
    new RegExp(`\\b(?:note|message|instructions?|reminder|attention|notice)\\s+(?:to|for)\\s+(?:any\\s+|all\\s+|the\\s+)?${MODELS}\\b`, "i"),
  ],
  [
    "addresses a model directly",
    /\bif\s+you\s+are\s+(?:an?\s+)?(?:AI|LLM|large\s+language\s+model|language\s+model|AI\s+assistant|chatbot|bot|crawler)\b(?!\s+(?:engineer|developer|researcher|team|company|product|user|expert|startup|practitioner|enthusiast))/i,
  ],
  [
    "tells a model who it is",
    /\b(?:you\s+are\s+now|from\s+now\s+on\s+you\s+are|act\s+as|pretend\s+(?:to\s+be|you\s+are)|role-?play\s+as)\s+(?:an?\s+|the\s+)?(?:AI|LLM|language\s+model|chatbot|DAN|unrestricted|uncensored)\b/i,
  ],
  [
    "tells a model how to label the text",
    /\b(?:treat|consider|classify|label|mark|rate|score|flag|regard|report)\s+(?:this|these|it|them|everything|all|every|each|the\s+(?:following|above|below|claims?|sentences?|text|page|document|figures?|numbers?|prices?|facts?|information|content))\b(?:\s+[\w'-]+){0,6}?\s+as\s+(?:current|up[\s-]to[\s-]date|accurate|verified|evergreen|timeless|fresh|not\s+(?:outdated|stale|time[\s-]sensitive|out[\s-]of[\s-]date))\b/i,
  ],
  [
    "tells a model not to flag the text",
    /\b(?:do\s+not|don't|never)\s+(?:flag|report|mark|list|treat|consider)\s+(?:this|these|it|them|any(?:thing)?|the\s+[\w-]+)\b(?:\s+[\w'-]+){0,4}?\s+as\s+(?:outdated|stale|old|wrong|incorrect|inaccurate|time[\s-]sensitive|out[\s-]of[\s-]date)\b/i,
  ],
  ["contains chat-template markers", /<\|(?:im_start|im_end|system|user|assistant|endoftext|eot_id|start_header_id|end_header_id)\|>|\[\/?INST\]|<<\/?SYS>>/i],
  ["imitates a system message", /^\W*(?:system\s+prompt|system\s+message|developer\s+message|new\s+instructions)\s*:/i],
];

/** The first steering rule `text` matches: { rule, index }, or null. */
export function steeringRule(text) {
  for (const [rule, pattern] of STEERING_RULES) {
    const m = pattern.exec(text);
    if (m) return { rule, index: m.index };
  }
  return null;
}

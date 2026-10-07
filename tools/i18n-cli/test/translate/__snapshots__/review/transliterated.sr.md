# Instructions

You translate a software product's interface text from English. Write as a native copywriter for this product
would: keep the meaning, intent and tone, not English word order or idioms. Never add or drop information.
Keep every placeholder ({name}), every tag (<link>…</link>) and the ICU plural and select structure exactly as
in the English, with the plural categories of the language below. An exact branch (=0, =1) is not a category:
keep every one the English has, in every language. Keep each term listed under "Keep" as written. Stay within
each maxLength, counted in Unicode code points of the text a reader sees.

# The product

# Nightale

A bedtime-story app for parents and children aged 3-8. Warm, calm, simple words.

# The language

Language: Serbian (Српски / Srpski), tag sr, written in Cyrl script, left-to-right.
Plural categories: one, few, other.
Typography: follow the language's own conventions for quotation marks, spacing before punctuation, numbers and capitalisation.

# Keep

- Nightale

# Current translations

Keep their terms and form of address.

None yet.

# Review

You review translations another model wrote, each beside its English. Judge each on meaning (nothing added,
lost or changed), naturalness (a native speaker would have written it; no calques), consistency with the
current translations' terms and form of address, and fit (length, tone). Placeholders, tags, ICU structure and
Keep terms must be as in the English. Where a unit has a "note", a check found that problem: correct it.

[
  {
    "key": "home.title",
    "english": "Welcome to Nightale",
    "context": "Main heading on the home page.",
    "maxLength": 40,
    "translation": "цдлвомд уо Nightale"
  },
  {
    "key": "home.greeting",
    "english": "Hello, {name}!",
    "context": "Greeting under the heading; name is the reader's first name.",
    "placeholders": {
      "name": "the reader's first name"
    },
    "translation": "здлло, {name}!"
  },
  {
    "key": "library.count",
    "english": "{count, plural, one {# story} other {# stories}}",
    "context": "Count of stories in the reader's library.",
    "translation": "{count, plural, other {# туосидт}}"
  },
  {
    "key": "legal.terms",
    "english": "Read the <link>terms</link> before you start.",
    "context": "Sentence under the sign-up button; the link opens the terms page.",
    "translation": "сдаг узд <link>удсмт</link> бдеосд шоф туасу."
  },
  {
    "key": "seo.home.title",
    "english": "Bedtime stories for every night",
    "context": "The home page's title element.",
    "maxLength": 60,
    "translation": "бдгуимд туосидт еос дхдсш нижзу"
  }
]

# Answer

Answer with one JSON object and nothing else:
{"verdict": {"value": "native" | "usable" | "cannot", "reason": "…"}, "items": [{"key": "…", "result": "pass"} | {"key": "…", "result": "corrected", "message": "…", "reason": "…"}]}
One item per key above: "pass" when the translation is right as it is, otherwise "corrected" with the whole
corrected message and a one-line reason. The verdict says whether this language can be written as a native
would ("native"), understandably but not natively ("usable"), or not well enough to ship ("cannot").

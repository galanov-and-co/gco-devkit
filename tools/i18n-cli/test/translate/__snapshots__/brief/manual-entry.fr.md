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

Language: French (Français), tag fr, written in Latn script, left-to-right.
Plural categories: one, many, other.
Typography: follow the language's own conventions for quotation marks, spacing before punctuation, numbers and capitalisation.

# Keep

- Nightale

# Current translations

Keep their terms and form of address.

{
  "home.greeting": "Bonjour, {name} !",
  "brand.name": "Nightale"
}

# Other text of the same screens

English, for context only; do not translate it.

[
  {
    "key": "home.greeting",
    "english": "Hello, {name}!",
    "context": "Greeting under the heading; name is the reader's first name."
  }
]

# Translate

[
  {
    "key": "home.title",
    "english": "Welcome to Nightale",
    "context": "Main heading on the home page.",
    "maxLength": 40
  },
  {
    "key": "library.count",
    "english": "{count, plural, one {# story} other {# stories}}",
    "context": "Count of stories in the reader's library."
  },
  {
    "key": "legal.terms",
    "english": "Read the <link>terms</link> before you start.",
    "context": "Sentence under the sign-up button; the link opens the terms page."
  },
  {
    "key": "seo.home.title",
    "english": "Bedtime stories for every night",
    "context": "The home page's title element.",
    "maxLength": 60
  }
]

# Answer

Answer with one JSON object and nothing else:
{"verdict": {"value": "native" | "usable" | "cannot", "reason": "…"}, "items": [{"key": "…", "message": "…", "doubt": "…"}]}
One item per key above, the message in ICU MessageFormat. Add "doubt" only when the English is ambiguous. The
verdict says whether you can write this language as a native would ("native"), understandably but not natively
("usable"), or not well enough to ship ("cannot").

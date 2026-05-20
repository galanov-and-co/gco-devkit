# @galanov-and-co/gco-doctor

Single entry point for GCO project compliance and production-readiness checks:
scaffold conformance, asset/SEO readiness, database structure, and
documentation conventions.

```
gco-doctor [--root <path>]   # default: current working directory
gco-doctor --rule <name>     # run a single named rule
gco-doctor --list            # list available rules
```

Rules: `scaffold`, `assets`, `seo`, `db-structure`, `docs`. Exits non-zero if
any rule reports an issue.

# Price detection in free-form supplier messages

## Bottom line

- **No off-the-shelf JavaScript library is a drop-in replacement for `extractPrices`.** The closest, `price-extractor`, understands ISO currency codes, the `TSh` alias, and amounts, but not `Kwacha`, `MWK`, `bei`, `/=`, ranges, or the rendered output Ratlos needs.
- **Harden the existing custom detector.** Keep currency anchoring, replace `parseAmount` with a separator resolver, add explicit guards, confidence scoring, and text spans.
- **Do not add a runtime dependency.** Use `Intl.NumberFormat` for output (already built in) and `fast-check` only as a development dependency for property tests.
- **Target precision >= 0.98 and recall >= 0.95 for price markers**, with recall >= 0.99 on explicit currency formats. A false marker closes a Product Chunk, so precision is weighted more heavily than recall.
- **Effort: roughly 2-4 engineer-days**, including fixtures, an adversarial corpus, and tuning. No database or API changes.
- **Keep the public contract unchanged:** `extractPrices`, `extractPriceAmounts`, `formatPriceListing`, and all existing tests must continue to pass.

## The validator analogy

Email validation is a useful comparison because it is also a syntax-plus-semantics problem. A regex can check for one `@` and a dotted domain, but it cannot tell you whether the domain exists, accepts mail, or belongs to a disposable provider. Production validators combine a syntax pass, semantic checks, and often a library.

Price detection has the same shape.

| Layer | Email validation | Price detection |
| --- | --- | --- |
| Lexical | `local@domain` shape | currency anchor plus digit shape |
| Semantic | domain exists, MX record, disposable domain | separator meaning, zero-decimal currencies, range order |
| Contextual | role account, typo, disposable signup | phone number, model year, size, quantity, percentage, date |
| Policy | allow or reject the address | allowed currencies, default currency, confidence threshold |
| Library role | `validator.js` and similar | `price-parser`, Microsoft recognizers, and similar |

The lesson is not "use a library" or "write a regex". It is that a regex handles the lexical layer well, while the semantic and contextual layers need explicit rules. For Ratlos, those rules are domain-specific enough that a general-purpose library cannot replace them.

## What the current detector does

`src/domain/prices.ts` builds nine regular expressions: one for each currency and side (prefix or suffix), plus a bare "`bei` / `price` / `cost`" pattern. Each pattern uses the same `AMOUNT` and `RANGE` fragments:

- amounts: `25000`, `25,000`, `25 000`, `12.50`
- ranges: two amounts separated by `-`, `–`, `—`, or `to`
- currencies: `TSh`/`Tsh`/`TZS`/`shs`/`shilingi`, `$`/`USD`/`dollars`, `Kwacha`/`ZMW`/`K`, and `MWK`
- bare context: `bei`, `price`, `cost`, optionally followed by `ya` or `ni`
- suffix forms: `25,000 TSh`, `25,000/=`, `750 K`

`parseAmount` strips commas and whitespace, then calls `Number.parseFloat`. `extractPriceAmounts` sorts matches by position and deduplicates by `currency:start:end`. `extractPrices` renders rounded whole units. `splitAtPriceMarkers` only checks whether the result is non-empty, so a missed or false price changes post boundaries.

### Contract to preserve

| Export | Caller | Contract |
| --- | --- | --- |
| `extractPrices(text, defaultCurrency?)` | `src/aggregator/batch.ts` | returns rendered price strings, in order |
| `extractPriceAmounts(text, defaultCurrency?)` | `formatPriceListing` | returns `PriceAmount[]` with currency, value, index |
| `formatPriceListing(...)` | post rendering | adds converted equivalents |
| `PriceCurrency` | several modules | `TSh`, `USD`, `ZMW`, `MWK` |
| `DefaultCurrency` | config | `TSh`, `USD`, `Kwacha`, `ZMW`; `Kwacha` maps to `ZMW` |

## Verified behavior and gaps

The following outputs were produced by running the current detector. The "expected" column is the behavior a hardened detector should provide.

| Input | Current output | Expected | Gap |
| --- | --- | --- | --- |
| `TZS 8 000` | `TSh 8,000` | `TSh 8,000` | works |
| `TSh 25,000 - 30,000` | `TSh 25,000 - 30,000` | same | works |
| `Kwacha 350` | `ZMW 350` | same | works |
| `Bei 350` with `Kwacha` | `ZMW 350` | same | works |
| `Sizes 38 39 40 41, 100% cotton, 2024 model` | `[]` | `[]` | works |
| `New stock 5000 pieces arrived` | `[]` | `[]` | works |
| `Tsh 5000 ... TSh 5,000` | `TSh 5,000` | one price | works |
| `tzs.30,000` | `[]` | `TSh 30,000` | dot between code and amount is not allowed |
| `MWK.1,200` | `[]` | `MWK 1,200` | same |
| `Kwacha.350` | `[]` | `ZMW 350` | same |
| `TSh 30.000` | `TSh 30` | `TSh 30,000` | period-thousands read as decimal |
| `30.000 TSh` | `TSh 30` | `TSh 30,000` | same |
| `TSh 1.000,50` | `TSh 1` | `TSh 1,001` after rounding | separator order not handled |
| `TSh 25k` | `TSh 25`, `ZMW 25` | `TSh 25,000` | `k` suffix misread as Zambian kwacha |
| `TSh 25,000 K` | `TSh 25,000`, `ZMW 25,000` | `TSh 25,000` | `K` after a TSh amount creates a second price |
| `TSh 25,000 hadi 30,000` | `TSh 25,000` | `TSh 25,000 - 30,000` | Swahili range word not supported |
| `TSh 25,000 mpaka 30,000` | `TSh 25,000` | `TSh 25,000 - 30,000` | same |
| `TSh 25,000 − 30,000` | `TSh 25,000` | `TSh 25,000 - 30,000` | Unicode minus not normalized |
| `TSh 25,000 to 30,000` | range | range | works |
| `25000/=` with `DEFAULT_CURRENCY=USD` | `TSh 25,000` | `USD 25,000` | `/=` hardcodes TSh, contrary to README |

Structural gaps behind these examples:

1. **Anchor spacing is too strict.** The regex allows only whitespace, `:`, or `=` between a currency and its amount. Real messages use `.`, `-`, and `:` inconsistently.
2. **Amount parsing has no separator model.** Removing commas and parsing the rest as a float makes `30.000` equal to 30 and `1.000,50` equal to 1.
3. **`K` is overloaded.** `K 500` and `500 K` mean kwacha, `25k` means twenty-five thousand, and `K` can also be a stray letter. A single lookaround cannot distinguish all three.
4. **Range vocabulary is incomplete.** `hadi`, `mpaka`, and Unicode minus signs are common in East African messages.
5. **There is no confidence layer.** A candidate either matches a regex or it does not; there is no way to rank an explicit `TZS 30,000` above an ambiguous `30.000`.
6. **Deduplication is value-only.** It collapses identical prices at different positions, which is correct for display but hides repeated mentions from diagnostics.
7. **There are no text spans.** `PriceAmount` has an `index` and numeric start/end, but not the source text span. Spans are useful for tests, highlighting, and corpus labeling.
8. **Shorthand and number words are absent.** `25k`, `25K`, `elfu 25`, and `25,000/=` are not handled consistently.
9. **`/=` ignores the default currency.** `README.md` says a bare amount before `/=` is `DEFAULT_CURRENCY`, but the current pattern hardcodes `TSh`.

## Library landscape

Download figures are npm weekly downloads for the week ending 2026-12-02. Sizes are unpacked npm package sizes. Publish dates are the latest npm release, not the last repository commit.

### Free-text and price detectors

| Package | Latest (published) | License | Unpacked | Weekly | What it actually does | Verdict |
| --- | --- | --- | ---: | ---: | --- | --- |
| `price-parser` | 3.4.0 (2018-11-29) | ISC | 54.7 kB | 2,125 | Finds ISO-code or symbol amounts in text; `parseAll` returns value and currency | Not suitable as core |
| `price-extractor` | 2.1.2 (2026-10-18) | GPL-3.0 | 79.2 kB | 1,352 | Extracts one `{ price, code }` from an explicit code and amount | Not drop-in |
| `extract-price` | 1.2.0 (2019-01-05) | BSD-3-Clause | 32.6 kB | 81 | Finds `$`, `£`, `€`, `USD`, `EUR`, `GBP` amounts; returns minor units | Unsafe for free text |
| `parse-price` | 1.1.8 (2022-06-23) | MIT | 16.6 kB | 9,193 | Returns one number from a localized price string | Not a detector |
| `@microsoft/recognizers-text-number-with-unit` | 1.3.1 (2023-07-28) | MIT | 6.30 MB | 88,489 | Currency recognition for a fixed set of cultures | Partial, heavy |
| `compromise` + `compromise-numbers` | 14.21.0 (2026-11-26) / 1.4.0 (2021-06-23) | MIT | 2.97 MB + 125 kB | 1,401,967 / 15,303 | English money phrases and symbols | Not suitable |
| `wink-nlp` | 2.4.0 (2025-06-30) | MIT | 656 kB + 3.83 MB model | 654,828 | Entity tagger; `MONEY` for `$`/`USD` only | Not suitable |
| `node-nlp` | 5.0.0-alpha.5 (2025-01-23) | MIT | 81.5 kB + 15 packages | 23,843 | Full NLP pipeline with optional Microsoft/Duckling entities | Not suitable |

`@microsoft/recognizers-text-currency` **does not exist**; the npm registry returns 404. Currency recognition lives in `@microsoft/recognizers-text-number-with-unit`.

### Money, number, and test primitives

| Package | Latest (published) | License | Unpacked | Weekly | Role | Verdict |
| --- | --- | --- | ---: | ---: | --- | --- |
| `currency.js` | 2.0.4 (2021-05-19) | MIT | 36.2 kB | 878,032 | Money arithmetic and formatting | Not a detector |
| `dinero.js` | 2.0.2 (2026-03-13) | MIT | 858 kB | 860,420 | Immutable money objects and arithmetic | Not a detector |
| `parse-decimal-number` | 1.0.0 (2017-08-16) | MIT | about 4.7 kB tarball | 162,577 | Parses one number with explicit locale separators | Stale; easy to replace |
| `numbro` | 2.5.0 (2024-04-04) | MIT | 1.27 MB | 735,506 | Number formatting and localization | Not a detector |
| `@microsoft/recognizers-text-number` | 1.3.1 (2023-07-27) | MIT | 3.75 MB | 145,675 | Number, ordinal, and percentage recognition | Not a currency detector |
| `wink-nlp-utils` | 2.1.0 (2022-10-12) | MIT | 208 kB | 85,429 | String and token utilities | No price semantics |
| `fast-check` | 4.11.0 (2026-11-21) | MIT | 1.54 MB | 70,165,789 | Property-based testing | Dev-only, useful |

### Notes on the plausible candidates

#### `price-parser`

Verified with `parseFirst`:

| Input | Result |
| --- | --- |
| `TZS 8,000` | `{ floatValue: 8000, currencyCode: 'tzs' }` |
| `USD 12.50` | `{ floatValue: 12.5, currencyCode: 'usd' }` |
| `TSh 45,000` | `null` |
| `Kwacha 350` | `null` |
| `bei 25000` | `null` |
| `25000/=` | `null` |
| `TSh 25,000 - 30,000` | `null` |

It supports ISO codes (`TZS`, `MWK`, `ZMW`) but not the `TSh` alias, `Kwacha`, bare `bei`, `/=`, or ranges. It returns no match index or source span. The latest release is from 2018, the npm repository URL returns 404, and the package is unmaintained. It is useful only as a secondary oracle for ISO-code cases.

#### `price-extractor`

Verified with `searchPriceAndCode` on 2.1.2:

| Input | Result |
| --- | --- |
| `TSh 45,000` | `{ price: 45000, code: 'TZS' }` |
| `TZS 8,000` | `{ price: 8000, code: 'TZS' }` |
| `USD 12.50` | `{ price: 12.5, code: 'USD' }` |
| `MWK 1,200` | `{}` |
| `Kwacha 350` | `{}` |
| `K 500` | `{ price: 500, code: 'MMK' }` |
| `TSh 25,000 - 30,000` | `{}` |

It is actively maintained (4 open issues, last push 2026-10-21), but it is a single-string extractor: one price, one code, no free-text scan, no ranges, no `Kwacha`, and no `MWK`. It maps `K` to Myanmar Kyat. It is GPL-3.0, which needs a licensing review before distribution. It is not drop-in.

#### `extract-price`

Verified behavior:

| Input | Result |
| --- | --- |
| `USD 12.50` | `[{ amount: 1250 }]` |
| `Kwacha 350` | `[{ amount: 35000 }]` |
| `TSh 45,000` | `[]` |
| `TSh 25,000 - 30,000` | `[]` |
| `call 0754123456` | `[{ amount: 75412345600 }]` |
| `2024 model` | `[{ amount: 202400 }]` |
| `New stock 5000 pieces arrived` | `[{ amount: 500000 }]` |

It recognizes only `$`, `£`, `€`, `USD`, `EUR`, and `GBP`, returns amounts multiplied by 100, and has no context guards. It is unsafe for supplier chatter.

#### `parse-price`

Despite the name, this is a single-string number parser, not a free-text detector. Verified:

| Input | Result |
| --- | --- |
| `$1,234.56` | `1234.56` |
| `TSh 45,000` | `45000` |
| `Kwacha 350` | `350` |
| `25,000/=` | `25000` |
| `TSh 25,000 - 30,000` | `2500030000` (concatenated) |
| `K 500 and 750 K` | `500750` (concatenated) |
| `New stock 5000 pieces arrived` | `5000` |
| `call 0754123456` | `754123456` |

It returns one number with no currency, no range, and no spans. It is not a candidate for the core.

#### Microsoft recognizers

`@microsoft/recognizers-text-number-with-unit` supports English, EnglishOthers, Chinese, Spanish, Portuguese, French, and Japanese, but not Swahili. Its English currency lexicon includes `tsh`, `tzs`, `mwk`, `malawian kwacha`, `zmw`, and `zambian kwacha`, but not standalone `Kwacha`, `bei`, or `/=`.

Verified behavior of `recognizeCurrency(text, 'en-us')`:

| Input | Resolution |
| --- | --- |
| `TSh 45,000` | `{ value: '450', unit: 'Tanzanian shilling', isoCurrency: 'TZS' }` |
| `TZS 8,000` | `{ value: '80', ... }` |
| `MWK 1,200` | `{ value: '12', unit: 'Malawian kwacha', isoCurrency: 'MWK' }` |
| `USD 12.50` | `{ value: '0.125', ... }` |
| `$5.50` | `{ value: '5.5', ... }` |
| `Kwacha 350` | `[]` |

The ISO-code forms are divided by 100, while the `$` form is not. Any integration would need a correction layer and would still lack Swahili, `Kwacha`, and ranges. The package is 6.3 MB unpacked and transitively pulls in `lodash` and `bignumber.js`. It is not a practical core.

#### `compromise` + `compromise-numbers`

`compromise` is active and popular, but `compromise-numbers` last shipped in 2021. `.money()` recognizes `$5.50`, `USD 12.50`, `€20`, `£20`, `20 dollars`, `20 euros`, and `20 pounds`. It returns `[]` for `TSh 45,000`, `TZS 8,000`, `MWK 1,200`, `Kwacha 350`, and `EUR 20`. It returns matched text rather than structured currency and amount, and it does not handle ranges.

#### `wink-nlp` and `wink-nlp-utils`

With the default English model, `wink-nlp` tags `USD 12.50` and `$5.50` as `MONEY`. It tags `TSh 45,000`, `TZS 8,000`, `MWK 1,200`, `Kwacha 350`, and `EUR 20` as `CARDINAL`. `wink-nlp-utils` is a string utility library with no price semantics. The model is 3.8 MB, which is a large addition for a rule that already exists in the domain layer.

#### `node-nlp`

`node-nlp` is on a 5.0.0 alpha, depends on 15 `@nlpjs` packages including `lang-all`, and has 115 open issues. Its entity support comes from Microsoft and Duckling recognizers, so it inherits their culture limits and lacks Swahili. It is too heavy and too indirect for a single extraction rule.

#### Money libraries

`currency.js` and `dinero.js` operate on an amount you already have. They do not find prices in text. `numbro` formats numbers; it does not detect them. `parse-decimal-number` parses one number with explicit locale separators, but it is a 2017 package and a small separator resolver is simpler to own.

## Is any library a drop-in replacement?

**No.** `extractPrices` is not a generic "find a number with a currency symbol" function. Its contract includes:

- domain aliases: `TSh`, `Tsh`, `TZS`, `shs`, `shilingi`, `$`, `USD`, `dollars`, `Kwacha`, `ZMW`, `K`, `MWK`
- bare context: `bei`, `price`, `cost`, optionally `ya` or `ni`
- suffix forms: `/=`, `750 K`, `45,000 TSh`
- ranges with `-`, `–`, `—`, `to`
- a configurable default currency, with `Kwacha` mapping to `ZMW`
- deduplication and whole-unit rendering
- a boolean "is this message a Price Marker?" signal for chunking

A coverage summary:

| Requirement | Current custom | `price-parser` | `price-extractor` | `extract-price` | `parse-price` | Microsoft | `compromise` | `wink-nlp` | `node-nlp` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `TSh` alias | yes | no | yes, as TZS | no | number only | yes | no | no | no |
| `TZS` | yes | yes | yes | no | number only | yes | no | no | no |
| `Kwacha` word | yes | no | no | no | number only | no standalone | no | no | no |
| `K` shorthand | yes | no | wrong (MMK) | no | number only | partial | no | no | no |
| `MWK` | yes | yes | no | no | number only | yes | no | no | no |
| `bei` / `price` / `cost` | yes | no | no | no | no | no | no | no | no |
| `/=` suffix | yes | no | no | no | number only | no | no | no | no |
| ranges | yes | no | no | no | concatenates | no | no | no | no |
| multiple prices | yes | yes | one | amounts only | no | yes | partial | entities | partial |
| source spans | index only | no | no | no | no | yes | no | partial | partial |
| rendered output | yes | no | no | no | no | no | no | no | no |

The closest single package is `price-extractor`, but a wrapper around it would still need to add `MWK`, `Kwacha`, `bei`, `/=`, ranges, spans, and rendering. That wrapper is most of the custom work, plus a GPL-3.0 dependency.

## Recommended architecture

Keep the domain model and the public API. Replace the internals of `extractPriceAmounts` with a small pipeline:

1. Normalize the text.
2. Find currency anchors.
3. Scan an amount next to each anchor.
4. Resolve separators and scale.
5. Apply context guards and score the candidate.
6. Extend valid ranges.
7. Deduplicate and render.

### 1. Normalization

```ts
const DASHES = /[\u2010-\u2015\u2212]/g;
const SPACES = /[\u00A0\u2007\u2009\u202F]/g;

export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(SPACES, ' ')
    .replace(DASHES, '-')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}
```

NFKC collapses full-width digits and compatibility characters. It can change string length, so if exact source spans are required, build an index map or apply only the length-preserving replacements while matching. For marker detection, a normalized copy plus original-text spans is enough.

### 2. Anchors

Use a lexicon rather than one regex per pattern. Each anchor carries a side and a weight.

| Currency | Prefix examples | Suffix examples | Notes |
| --- | --- | --- | --- |
| `TSh` | `TSh`, `Tsh`, `TZS`, `shs`, `shilingi` | `TSh`, `Tsh`, `TZS`, `shs`, `shilingi` | `TZS` maps to `TSh` |
| `USD` | `$`, `USD`, `US$`, `dollar`, `dollars` | same | |
| `ZMW` | `Kwacha`, `ZMW`, `K` | same | `K` is ambiguous |
| `MWK` | `MWK` | `MWK` | explicit Malawi kwacha |
| default | `bei`, `price`, `cost` + optional `ya`/`ni` | `bei`, `price`, `cost`, `/=` | maps to `DEFAULT_CURRENCY` |

Anchor regexes should be boundary-aware:

```ts
const T_SH = /(?<![A-Za-z])t\s?sh(?![A-Za-z])/i;
const TZS = /(?<![A-Za-z])tzs(?![A-Za-z])/i;
const SHS = /\bshs?\b/i;
const SHILINGI = /\bshilingi\b/i;
const USD = /(?:\$|(?<![A-Za-z])usd(?![A-Za-z])|(?<![A-Za-z])us\$(?![A-Za-z])|(?<![A-Za-z])dollars?(?![A-Za-z]))/i;
const MWK = /(?<![A-Za-z])mwk(?![A-Za-z])/i;
const ZMW = /(?:kwacha|zmw|(?<![A-Za-z\d])k(?![A-Za-z]))/i;
const THOUSAND_K = /(?<=\d)k\b/i; // 25k means 25,000, not kwacha
```

The important lookarounds:

- `(?<![A-Za-z])` and `(?![A-Za-z])` stop `TSh` from matching inside a word and stop `MWK` from matching part of an identifier.
- `(?<![A-Za-z\d])k(?![A-Za-z])` matches `K 500` and `K500` but not `25k`, `Nike`, or `OK`.
- `(?<=\d)k\b` is the separate thousand shorthand. It must be checked before the ZMW anchor, or the ZMW pattern must exclude a `k` preceded by a digit.
- `\b` around `shs`, `shilingi`, and `dollars` keeps them from matching inside longer words.

A suffix anchor is only valid when an amount sits immediately before it, with at most whitespace and harmless punctuation between. Reject the candidate if the gap contains anything else. This prevents a stray `TSh` elsewhere in the message from claiming a distant number.

### 3. Amount scanning

Use a bounded amount pattern and scan only next to an anchor.

```ts
const AMOUNT_AT = /\d+(?:[ \u00A0\u202F.,]\d+)*/y;

interface AmountSpan {
  raw: string;
  start: number;
  end: number;
}

function scanAmount(text: string, from: number): AmountSpan | undefined {
  AMOUNT_AT.lastIndex = from;
  const match = AMOUNT_AT.exec(text);
  if (!match) return undefined;
  return { raw: match[0], start: match.index, end: match.index + match[0].length };
}

function skipFiller(text: string, from: number): number {
  let i = from;
  while (i < text.length && /[\s:=.\-]/.test(text[i]!)) i++;
  return i;
}
```

For a suffix anchor, scan backward over a small window and take the last amount:

```ts
function scanAmountBefore(text: string, to: number): AmountSpan | undefined {
  const windowStart = Math.max(0, to - 32);
  const slice = text.slice(windowStart, to);
  const re = /\d+(?:[ \u00A0\u202F.,]\d+)*/g;
  let last: RegExpExecArray | undefined;
  for (const match of slice.matchAll(re)) last = match;
  if (!last) return undefined;
  const start = windowStart + (last.index ?? 0);
  return { raw: last[0], start, end: start + last[0].length };
}
```

The pattern does not consume trailing sentence periods because every separator must be followed by another digit. That keeps `TSh 25,000.` from parsing as `25,000.`.

### 4. Separator resolution

This is the core fix. Do not strip separators and call `parseFloat`. Decide what each separator means first.

| Shape | Interpretation | Rule |
| --- | --- | --- |
| `25000` | 25000 | no separator |
| `25,000` | 25000 | comma followed by exactly three digits: grouping |
| `25 000` | 25000 | space is always grouping |
| `25.000` | 25000 for `TSh`/`MWK`; 25000 with lower confidence for `USD`/`ZMW` | period followed by three digits: grouping in zero-decimal contexts |
| `12.50` | 12.5 | one or two trailing digits: decimal |
| `1.234,56` | 1234.56 | both separators: rightmost is decimal, the other groups in threes |
| `1,234.56` | 1234.56 | same rule |
| `1.234.567` | 1234567 | repeated separator with three-digit groups: grouping |
| `1,23,456` | reject | not three-digit groups; Indian grouping is out of scope |
| `30.000,00` | 30000.00 | both separators; rightmost decimal |

Implementation:

```ts
const ZERO_DECIMAL: ReadonlySet<PriceCurrency> = new Set(['TSh', 'MWK']);

interface ParsedAmount {
  value: number;
  ambiguous: boolean;
}

function validGrouping(intPart: string, sep: '.' | ','): boolean {
  const parts = intPart.split(sep);
  return (
    parts.length > 1 &&
    /^\d{1,3}$/.test(parts[0]!) &&
    parts.slice(1).every((part) => part.length === 3)
  );
}

function splitLast(text: string, sep: '.' | ','): [string, string] {
  const index = text.lastIndexOf(sep);
  return [text.slice(0, index), text.slice(index + 1)];
}

function resolveAmount(raw: string, currency: PriceCurrency): ParsedAmount | undefined {
  const text = raw.replace(/[\s\u00A0\u202F]/g, '');
  if (!/^\d[\d.,]*$/.test(text)) return undefined;

  const dots = (text.match(/\./g) ?? []).length;
  const commas = (text.match(/,/g) ?? []).length;
  let decimal: '.' | ',' | undefined;

  if (dots > 0 && commas > 0) {
    decimal = text.lastIndexOf('.') > text.lastIndexOf(',') ? '.' : ',';
    const grouping = decimal === '.' ? ',' : '.';
    if (!validGrouping(text.slice(0, text.lastIndexOf(decimal)), grouping)) return undefined;
  } else if (dots > 0 || commas > 0) {
    const sep: '.' | ',' = dots > 0 ? '.' : ',';
    const parts = text.split(sep);
    if (parts.length > 2) {
      if (!parts.slice(1).every((part) => part.length === 3)) return undefined;
    } else {
      const tail = parts[1] ?? '';
      if (tail.length <= 2) decimal = sep;
      else if (tail.length !== 3) return undefined;
      // A three-digit tail is grouping; it is ambiguous for non-zero-decimal currencies.
    }
  }

  const [intRaw, fracRaw = ''] = decimal ? splitLast(text, decimal) : [text, ''];
  const integer = intRaw.replace(/[.,]/g, '');
  const fraction = fracRaw.replace(/[.,]/g, '');
  if (!/^\d+$/.test(integer) || (fraction && !/^\d+$/.test(fraction))) return undefined;
  if (integer.length > 15) return undefined;
  if (integer.length > 1 && integer.startsWith('0')) return undefined;

  const value = Number(`${integer}.${fraction || '0'}`);
  if (!Number.isFinite(value) || value <= 0) return undefined;

  return {
    value,
    ambiguous: decimal === undefined && dots + commas === 1 && !ZERO_DECIMAL.has(currency),
  };
}

export function parseAmount(raw: string, currency: PriceCurrency = 'TSh'): number | undefined {
  return resolveAmount(raw, currency)?.value;
}
```

This changes `parseAmount`'s return type from `number` to `number | undefined`. No module outside `prices.ts` imports it today, so that is safe. If you want strict source compatibility, keep the old signature and expose `resolveAmount` for internal use instead.

### 5. Context guards

Currency anchoring already removes most bare numbers. Guards handle the remaining ambiguity, especially for `K` and `bei`.

| Guard | Reject when | Examples |
| --- | --- | --- |
| Phone | bare amount is 10 digits starting with `0`, or 12 digits starting with `255` | `0754123456`, `+255 754 123 456` |
| Year | `19xx` or `20xx` near `model`, `year`, `mwaka` | `2024 model`, `mwaka 2024` |
| Size | 1-3 digit amount inside a `sizes?` / `uk` / `eu` region | `Sizes 38 39 40 41` |
| Quantity | bare amount followed by `pieces?`, `pcs?`, `units?`, `pairs?`, `kg`, `g`, `litres?` | `5000 pieces`, `20 pairs` |
| Percent | amount followed by `%` | `100% cotton`, `50% off` |
| Measurement | bare amount followed by `cm`, `mm`, `kg`, `g`, `ml`, `l` | `2.5 kg`, `30 cm` |
| Date | amount followed by `/\d{1,2}[/-]\d{2,4}` | `12/05/2024` |
| Time | amount followed by `:\d{2}` | `10:30` |
| Fraction | amount followed by `/\d+` | `1/2`, `3/4` |
| Model | alphanumeric token or long unseparated digits near `model` | `A1234`, `iPhone 15` |

Guards should normally apply only to bare or ambiguous anchors. A clear `TSh 5,000 pieces` is still a price, even though "pieces" follows it. An amount like `TSh 0754123456` is suspicious enough to reject regardless of the anchor.

### 6. Confidence scoring

Use a score to rank candidates and to drop weak ones. A simple additive model is enough.

| Signal | Weight |
| --- | ---: |
| ISO code (`TZS`, `USD`, `MWK`, `ZMW`) | 0.60 |
| Currency word (`shilingi`, `dollars`, `kwacha`) | 0.55 |
| Bare context (`bei`, `price`, `cost`) | 0.55 |
| Symbol (`$`, `/=`) | 0.50 |
| `K` shorthand | 0.50 |
| Grouping separator present | +0.10 |
| Decimal separator present | +0.05 |
| Valid ordered range | +0.10 |
| Ambiguous separator (`1.000`) | -0.15 |
| Amount outside plausible band | -0.20 |
| Long unseparated digits (10 or more) | -0.25 |
| Guard hit | reject |

Use a threshold of 0.50 for a Price Marker. Penalties apply to bare or ambiguous candidates; an explicit ISO code should not be dropped solely because its value falls outside the typical band. Plausible bands are soft penalties, not hard rejections:

| Currency | Typical range | Note |
| --- | --- | --- |
| `TSh` | 100 to 100,000,000 | shoes and clothing; tiny values are rare |
| `USD` | 0.5 to 100,000 | small accessories are possible |
| `ZMW` | 1 to 1,000,000 | |
| `MWK` | 100 to 100,000,000 | |

These bands should be tuned on real, anonymized messages. They are a way to rank candidates, not a way to define what a price can be.

### 7. Ranges

Extend a candidate only when the next token is a range separator and the next amount parses with the same currency.

```ts
const RANGE_SEPARATOR = /\s*(?:-|to|hadi|mpaka)\s*/i;

function rangeEnd(text: string, amount: AmountSpan, currency: PriceCurrency): number | undefined {
  const rest = text.slice(amount.end);
  const match = RANGE_SEPARATOR.exec(rest);
  if (!match) return undefined;

  const start = amount.end + match.index + match[0].length;
  const next = scanAmount(text, start);
  if (!next) return undefined;

  const parsed = resolveAmount(next.raw, currency);
  return parsed?.value;
}
```

`normalize` already turns the Unicode dashes into `-`, so the separator regex only needs `-`, `to`, `hadi`, and `mpaka`. Require the end to be greater than or equal to the start; if it is reversed, either swap the values or mark the range ambiguous. A range with a missing or invalid end should fall back to the start value, not discard the price.

Avoid interpreting bare `2024-2025` as a price range. Ranges only extend from an already anchored candidate.

### 8. Deduplication and rendering

Keep the current rendering behavior:

```ts
function money(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(value));
}
```

Deduplicate by value per message, preserving the first occurrence:

```ts
interface Candidate {
  currency: PriceCurrency;
  value: number;
  end?: number;
  amountStart: number;
  amountEnd: number;
  score: number;
}

function dedupe(candidates: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  const result: Candidate[] = [];

  for (const candidate of candidates.sort((a, b) => a.amountStart - b.amountStart)) {
    const key = `${candidate.currency}:${candidate.value}:${candidate.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }

  return result;
}
```

This keeps the current output behavior (for example, `Tsh 5000 ... TSh 5,000` becomes one `TSh 5,000`) while retaining the original span on the surviving candidate. Keep a separate internal list of all candidates if diagnostics or highlighting need every mention.

Resolve overlapping anchors before deduplication. If two candidates share the same amount span, keep the higher score, and prefer an explicit ISO or word anchor over a bare `K`. This turns `TSh 25,000 K` into a single `TSh 25,000` while keeping `K 500 and 750 K` as two ZMW prices.

## Test strategy

### Table-driven fixtures

Move the examples into a single table so new cases are cheap to add:

```ts
interface PriceCase {
  name: string;
  text: string;
  currency?: DefaultCurrency;
  expected: string[];
}

const cases: PriceCase[] = [
  { name: 'dot after code', text: 'tzs.30,000', expected: ['TSh 30,000'] },
  { name: 'period thousands', text: 'TSh 30.000', expected: ['TSh 30,000'] },
  { name: 'mixed separators', text: 'TSh 1.000,50', expected: ['TSh 1,001'] },
  { name: 'thousand shorthand', text: 'TSh 25k', expected: ['TSh 25,000'] },
  { name: 'swahili range', text: 'TSh 25,000 hadi 30,000', expected: ['TSh 25,000 - 30,000'] },
  { name: 'unicode minus', text: 'TSh 25,000 − 30,000', expected: ['TSh 25,000 - 30,000'] },
  { name: 'explicit MWK', text: 'MWK.1,200', expected: ['MWK 1,200'] },
  { name: 'ambiguous K', text: 'TSh 25,000 K', expected: ['TSh 25,000'] },
];

for (const testCase of cases) {
  assert.deepEqual(
    extractPrices(testCase.text, testCase.currency),
    testCase.expected,
    testCase.name,
  );
}
```

### Adversarial corpus

Add a dedicated set of negative cases. Each one should return `[]` or a single correct price, never a false marker.

| Category | Examples |
| --- | --- |
| Phone numbers | `0754 123 456`, `+255 754 123 456`, `0754123456` |
| Years | `2024 model`, `2023/2024 collection`, `mwaka 2025` |
| Sizes | `Sizes 38 39 40 41`, `UK 8`, `EU 42` |
| Quantities | `5000 pieces`, `20 pairs`, `10 kg` |
| Percentages | `100% cotton`, `50% off` |
| Dates and times | `12/05/2024`, `2024-05-12`, `10:30` |
| Fractions | `1/2`, `3/4` |
| Measurements | `2.5 kg`, `30 cm`, `750 ml` |
| Model codes | `Nike A1234`, `iPhone 15` |
| Currency-like noise | `OK 500`, `Nike 500`, `25k` without a currency |
| Mixed lists | `TSh 25,000, 30,000` (only the first is anchored) |

The existing negative tests (`Sizes ...`, `New stock 5000 pieces arrived`) must remain in place.

### Property-based tests

Add `fast-check` as a dev dependency and assert invariants rather than hand-written examples.

```ts
import fc from 'fast-check';

const amount = fc.integer({ min: 1, max: 99_999_999 });

it('round-trips grouped TSh amounts', () => {
  fc.assert(
    fc.property(amount, (value) => {
      const grouped = value.toLocaleString('en-US');
      assert.deepEqual(extractPrices(`TSh ${grouped}`), [`TSh ${grouped}`]);
    }),
  );
});

it('never treats a bare quantity as a price', () => {
  fc.assert(
    fc.property(amount, (value) => {
      assert.deepEqual(extractPrices(`Stock ${value} pieces`), []);
    }),
  );
});

it('keeps a valid range ordered', () => {
  fc.assert(
    fc.property(amount, amount, (left, right) => {
      const low = Math.min(left, right);
      const high = Math.max(left, right);
      const text = `TSh ${low} - ${high}`;
      assert.deepEqual(extractPrices(text), [
        `TSh ${low.toLocaleString('en-US')} - ${high.toLocaleString('en-US')}`,
      ]);
    }),
  );
});
```

Useful properties:

- rendering is stable: re-extracting a rendered price yields the same value
- no bare number without a currency or bare context is ever returned
- duplicate mentions collapse to one output
- a reversed range either swaps or is rejected, never renders `high - low`
- arbitrary Unicode input never throws
- an amount with more than 15 integer digits is rejected

### Precision and recall

Build a gold corpus from 300-500 real, anonymized supplier messages. Label each price with currency, value, and optional end value, and label each message as a marker or not.

| Metric | Target | Why |
| --- | --- | --- |
| Marker precision | >= 0.98 | a false marker splits a Product Chunk |
| Marker recall | >= 0.95 | a missed marker delays or merges posts |
| Span precision | >= 0.95 | wrong values produce wrong listings |
| Span recall | >= 0.92 | |
| Explicit-currency recall | >= 0.99 | `TZS`, `USD`, `MWK`, `ZMW` should be reliable |
| Bare `bei` recall | >= 0.90 | bare context is inherently ambiguous |
| Adversarial false-positive rate | <= 0.5% | phone/year/size/quantity noise |

Measure marker precision and recall separately from span precision and recall. A message can be correctly recognized as a marker while the extracted amount is wrong.

### Backward compatibility

- `tests/prices.test.ts` must pass unchanged.
- `tests/aggregator.test.ts` must pass unchanged; it depends on `TSh 20,000` and `TSh 25,000` being markers.
- Add the new fixtures next to the existing tests rather than rewriting them.
- Keep `extractPrices` and `extractPriceAmounts` signatures. If `parseAmount` needs a currency parameter, make it optional and default to `TSh`.

## Options and recommendation

| Approach | Domain fit | Runtime deps | Effort | Main risk | Verdict |
| --- | --- | --- | --- | --- | --- |
| Keep current regex | medium | 0 | 0 | wrong values and missed markers | Baseline only |
| Harden custom detector | high | 0 | 2-4 days | maintaining edge cases | Recommended |
| Use an off-the-shelf detector | low | 1+ | 1-2 days plus wrapper | stale, heavy, no ranges/aliases | Reject |
| Hybrid: library detector plus custom wrapper | medium | 1+ | 2-4 days | still needs the same domain rules | Reject |
| Hybrid: custom detector plus library oracle | high | 0 runtime | 3-5 days | test-only maintenance | Acceptable |

### Recommendation

**Harden the custom detector.** It already encodes the domain vocabulary and the public contract. The missing pieces are mechanical: a separator resolver, a normalized text pass, a small set of guards, confidence scoring, and spans. None of those require a dependency, and all of them are directly testable.

Use libraries only as references and, where useful, test oracles:

- `price-parser` as a manual reference for ISO-code cases; do not add it as a dependency, because it is unmaintained
- `@microsoft/recognizers-text-number-with-unit` for a one-off second opinion on `TSh`/`TZS`/`MWK` forms; do not add it as a dependency
- `fast-check` as the only new development dependency, for property tests

Do not put any of them on the runtime path.

### Effort estimate

| Work | Estimate |
| --- | --- |
| Fix separator resolver, anchor spacing, `k` shorthand, Unicode dashes | 0.5-1 day |
| Refactor to anchor scan plus amount scan plus guards plus confidence | 1-1.5 days |
| Add table fixtures, adversarial corpus, property tests | 0.5-1 day |
| Build and evaluate the gold corpus, tune thresholds | 0.5-1 day |
| **Total** | **2-4 engineer-days** |

### Trade-offs

- **Custom:** full control, no dependency risk, exact domain fit, easy to keep the existing API. The cost is owning the edge cases and keeping the test corpus current.
- **Off-the-shelf:** less code to write initially, but the wrapper still has to add aliases, ranges, spans, and rendering. The result is a dependency plus roughly the same domain work, with less control over behavior.
- **Hybrid:** a library oracle improves confidence in tests but does not reduce the production code. It is worth doing only if the corpus is large enough to benefit from a second implementation.

## Sources

### Project sources

- `README.md`, "Price extraction": `README.md#price-extraction`
- Current detector: `src/domain/prices.ts`
- Current tests: `tests/prices.test.ts`
- Price-marker chunking: `src/aggregator/batch.ts`
- Domain terms: `GLOSSARY.md` ("Price Marker", "Product Chunk")
- Design decision: `docs/adr/0003-price-delimited-posts.md`

### Library sources

- `price-parser`: https://www.npmjs.com/package/price-parser, https://unpkg.com/price-parser@3.4.0/index.js, https://unpkg.com/price-parser@3.4.0/currencies.js
- `price-extractor`: https://www.npmjs.com/package/price-extractor, https://unpkg.com/price-extractor@2.1.2/dist/index.js, https://github.com/PruvoNet/price-extractor
- `extract-price`: https://www.npmjs.com/package/extract-price, https://unpkg.com/extract-price@1.2.0/dist/utilities/extractPrice.js, https://github.com/gajus/extract-price
- `parse-price`: https://www.npmjs.com/package/parse-price, https://github.com/caiogondim/parse-price.js
- `currency.js`: https://www.npmjs.com/package/currency.js, https://github.com/scurker/currency.js
- `dinero.js`: https://www.npmjs.com/package/dinero.js, https://github.com/dinerojs/dinero.js
- `parse-decimal-number`: https://www.npmjs.com/package/parse-decimal-number, https://github.com/andreaspitzer/parse-decimal-number
- `numbro`: https://www.npmjs.com/package/numbro, https://numbrojs.com/, https://github.com/BenjaminVanRyseghem/numbro
- Microsoft number recognizers: https://www.npmjs.com/package/@microsoft/recognizers-text-number, https://www.npmjs.com/package/@microsoft/recognizers-text-number-with-unit, https://github.com/microsoft/Recognizers-Text
- Microsoft culture list: https://raw.githubusercontent.com/microsoft/Recognizers-Text/master/JavaScript/packages/recognizers-number/src/culture.ts
- Microsoft English currency lexicon: https://raw.githubusercontent.com/microsoft/Recognizers-Text/master/JavaScript/packages/recognizers-number-with-unit/src/resources/englishNumericWithUnit.ts
- `compromise`: https://www.npmjs.com/package/compromise, https://compromise.cool/, https://github.com/spencermountain/compromise
- `compromise-numbers`: https://www.npmjs.com/package/compromise-numbers
- `wink-nlp`: https://www.npmjs.com/package/wink-nlp, https://winkjs.org/wink-nlp/entities.html, https://github.com/winkjs/wink-nlp
- `wink-nlp-utils`: https://www.npmjs.com/package/wink-nlp-utils, https://github.com/winkjs/wink-nlp-utils
- `node-nlp`: https://www.npmjs.com/package/node-nlp, https://github.com/axa-group/nlp.js
- `fast-check`: https://www.npmjs.com/package/fast-check, https://fast-check.dev/, https://github.com/dubzzz/fast-check
- npm download counts: https://api.npmjs.org/downloads/point/last-week/<package>

### Standards and platform references

- `Intl.NumberFormat`: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat
- Unicode normalization (NFKC): https://unicode.org/reports/tr15/
- Node.js minimum version and ESM setup: `package.json` (`"node": ">=22"`, `"type": "module"`)

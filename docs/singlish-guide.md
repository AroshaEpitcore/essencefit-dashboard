# EssenceFit — Singlish Understanding Guide (bot knowledge base)

The owner's reference for how customers actually write on WhatsApp — Sinhala script +
romanized Singlish + English, short, vowel-dropped and misspelled. The bot must
understand **meaning**, never demand correct spelling.

> This guide is **baked into the bot's system prompt** (`src/lib/waAgent.ts` →
> `buildSystemPrompt`, the "SINGLISH / SINHALA COMPREHENSION" block) and the
> deterministic colour/quantity detectors in `src/lib/waReply.ts` /
> `waAgent.ts`. Update both when you extend this list.

## 1. Availability / stock
`thiyenawada / thiyeda / tiyenawada / tynwda / thiyenwd / tiyeda / available da /
stock thiyeda / thawa thiyenawada` = "is it available / in stock?" ·
`nadda` = "don't you have it?" · `iwarai da` = "is it sold out?" ·
`aye enawada / aye genawada / aluth stock awada` = "will it be restocked?"

## 2. Colours (map → catalog colour name)
| Singlish / Sinhala | Colour |
|---|---|
| rathu, raththu | Red |
| kalu, kalupata | Black |
| sudu, suddha | White |
| nil, nila, blue | Blue |
| navy, navy blue | Navy Blue |
| kaha, yellow | Yellow |
| kola, green | Green |
| rosa, pink | Pink |
| thambili, orange | Orange |
| ash, dhum pata, grey | Grey |
| maroon | Maroon |
| cream | Cream |
| brown, brawn | Brown |

`colours monawada / mona colours / pata tika ewanna / colour list eka ewanna` = list in-stock colours.

## 3. Sizes
`size thiyenawada / sizes monawada`, `32 thiyeda`, `34 thiyenawada`, `XL thiyeda`,
`mata 34 one`, `waist eka 34`, `ina 36` ("ina"/"waist" = waist). `loku size` = bigger,
`podi size` = smaller. `size chart eka ewanna` = send the size chart.
→ reply that size's **Stock List** with the real in-stock colours (never "I'll send the chart" instead of the list).

## 4. Price / payment
`gana kiyada / ganak kiyada / ganak kiyanna / meka kiyada / price eka kiyada / keeyada / kiiyak wenawada / how much` = price.
`ekak kiyada / pair ekak kiyada` = per piece · `set ekak kiyada / pack price eka kiyada` = price of a set/pack.
**`1 kiyada / ekak kiyada` = price for ONE piece · `3k kiyada / 3 kiyada / 3ta kiyada` = price for THREE** —
⚠️ a lone small number (1/2/3) with `kiyada` is a PRICE-for-that-QUANTITY question, **NEVER a size**.
Shorts sizes are ONLY 28–40 and S–3XL, so **"1" is never "size 1"** — don't reply "size 1 is not in stock";
quote the per-piece price (or the range across sizes) and ask their size.
**`okkoma kiyada / items okkoma kiyada / total eka` = total of the items discussed so far**
(use conversation memory — not a single product price).
`aduma kiyada / last price eka kiyada / adu karanna puluwanda / discount ekak nadda / offer ekak thiyenawada /
wholesale gana kiyada / 3ta aduwak thiyenawada` = asking for a discount (prices fixed; only offer = free delivery on 3+).

## 5. Delivery
`delivery kiyada / delivery gana kiyada / courier kiyada` = delivery charge ·
`delivery free da / free delivery thiyenawada` = is it free (FREE at 3+ items) ·
`Colombo/Galle delivery kiyada` = charge for that district (ask district, then quote) ·
`kawadda labenne / dawas kiyak yanawada` = how many days · `tracking number eka denawada` = tracking.

## 6. Ordering intent
`mata ekak one / ekak gannam / order karanna one / order ekak danna / gannawa / gannam / ewanawa /
book karanna / reserve karanna / reserve karanna puluwanda / meeka order karanawa` = wants to order.
`mata 2k one / 3k denna / dekak dannako / size 32 ekak denna / black 2i red 1i` = ordering that qty/colour.
`kohomada order karanne / order karanne kohomada` = how do I order (explain: send size + colour + qty + address).
`details ewannam / address eka ewannam` = will send details · `order eka confirm karanna` = confirm the order.

## 7. Quantity & multi-item (short messages)
`2k / 2i / dekak` = 2 · `3k / 3i / thunak` = 3 · `hatharak` = 4 · `pahak` = 5 · `ekak` = 1 ·
`4k denna` = give 4 · `black 2k` / `2 black` = 2 black · `black 2i red 1i` / `red 1 black 2` = 2 black + 1 red ·
`32 2i` = two of size 32 (if context confirms) · `30 32 34` = sizes 30, 32, 34 ·
`okkom 3k / any 3` = 3 total / any three · `3 colors mix karala` = mix three colours ·
`ekama colour eken 3k` = three of the same colour.
**Never confuse quantity with size** (bare `32/34/36` = size; `2k/3k`, and a lone `1/2/3`, = qty).

## 8. Product info
`material/fabric eka mokakda`, `GSM kiyada`, `quality kohomada`, `thick da / patala da`,
`stretch wenawada`, `cotton da`, `original da / imported da`, `photos/real photo/video ekak ewanna`,
`wear karapu photo thiyeda`, `plain ewa thiyeda`, `logo print karanawada / custom design puluwanda`.

## 9. Payment
`payment karanne kohomada`, `bank details/account number ewanna`, `online pay puluwanda`,
`cash on delivery / COD puluwanda` (yes; East & North prepaid only), `kalin pay karanna oneda`,
`slip eka ewannada`, `payment kala / salli damma / transfer kala / slip eka damma` = customer paid.

## 10. Order status
`mage order eka ko / order eka yawuwada / dispatch kalada / yawala da`,
`thama awilla na / thama labune na` = not received yet, `order eka kawadda enne`,
`tracking number eka mokakda`, `status eka mokakda`, `order eka cancel/address change/size change karanna`.

## 11. Returns / exchange / complaints → human support (do NOT auto-promise)
`size eka hari na`, `maru karanna puluwanda / exchange karanawada`, `return karanna puluwanda`,
`damage wela`, `colour/size waradi`, `waradi item ekak awilla`, `refund one / salli apahu denna`,
`complaint ekak thiyenawa`. → acknowledge and say a team member will sort it out.

## 12. Negotiation
`adu karanna / last price / thawa adu nadda / wholesale denna / 10k gaththoth / bulk gannawanam /
podi discount ekak denna`. Prices are fixed; only offer = FREE delivery on 3+. Don't invent discounts.
`passe gannam / hithala kiyannam / balala kiyannam / dan salli na` = will decide later (don't push).
`hari gannam` = yes I'll take it · `epa thanks / mata ona na` = no.

## 13. Common words
meka=this · eka=that/one · ewa=those · okkoma/hemadema=all · thawa=more · dan=now ·
passe=later · ada=today · heta=tomorrow · ikmanata=quickly · hari=ok · ow/owne=yes ·
na=no/not · epa=don't want · puluwanda=is it possible · kohomada=how · mokakda=what ·
ko=where · kawadda=when · keeyada=how much · ewanna=send · danna=add · ganna=buy/take ·
thiyenne=available · genna=bring · yawanna=dispatch.

## 14–15. Typing styles & spelling variants
Same meaning, many spellings — don't depend on one:
`Thiyenawada` → Tynwda, Thiyenwd, Thiyeda, Tiyenawada · `Gannawa` → Gannw, Gnm, Gannam ·
`Kiyada` → Keeyada, Kiiyada, Kida · `Ewanna` → Ewpan, Ewanako, Ewnna · `Karanna` → Krnna, Karanwd ·
`Puluwanda` → Puluwnd · `Nadda` → Ndd · `One` → Ona, Oone, Oney · `Okkoma` → Okoma, Okkm ·
`Thawa` → Thw, Thavath · `Kohomada` → Kohomd, Khd · `Mokakda` → Mokkd, Mkd.
Infer unseen variants from context.

## 16. Conversation memory (critical)
Remember product + colour + size + qty across messages; short replies continue the last question:
- "Red thiyenawada?" → "ow" → "34?" = does the same product have size 34 in red.
- "Black 2k one" → "size?" → "32 ekai 34 ekai" = two black, one size 32 + one size 34.
- "Shorts 3k one" → "colours?" → "black 2, blue 1" = 3 shorts, 2 black + 1 blue.
- "Delivery kiyada?" → "district?" → "Galle" = delivery charge for Galle.
- "Red ekak one" → "size?" → "epa black denna" = change colour red → black.

## 17. AI rules
1. Understand Sinhala script, Singlish, English and mixed. 2. Tolerate misspelling, abbreviations, missing vowels.
3. Never require correct grammar. 4. Same meaning across spellings. 5. Remember product/colour/size/qty.
6. Understand "ow / na / 32 / black / 2k / hari". 7. Don't confuse quantity with size. 8. Don't assume colour/size.
9. Check real DB stock before confirming. 10. Check real prices & delivery before quoting. 11. Ambiguous → ask one short question.
12. Never invent stock, discounts, payment confirmations or delivery dates.

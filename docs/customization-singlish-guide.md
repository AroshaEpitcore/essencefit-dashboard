# EssenceFit — Customization Singlish Guide (bot knowledge base)

How customers ask about **custom printing / DTF / logos / designs** in Sinhala +
Singlish + English. The bot recognises these, helps gather the request, but
**never quotes a custom/print/DTF price** — it asks for the design and hands off
to a human for the quote (`[[HANDOFF:customization]]` → bot pauses + owner emailed).

> Baked into the bot's system prompt (`src/lib/waAgent.ts`, "CUSTOMIZATION /
> CUSTOM PRINTING / DTF" block). Handoff tag parsed in `src/lib/waReply.ts`
> (`parseHandoffTag`) and actioned in `waAgent.ts`.

## 1. Availability
`customize karanawada / custom karanna puluwanda / custom print karanawada`,
`design/logo ekak gahanna puluwanda`, `ape design ekak gahanna`, `name/photo ekak print karanna`,
`custom T-shirt hadanawada`, `personalize karanna puluwanda`, `print karala denawada`. ("gahanna" = print/apply)

## 2. Price (never quote — ask for the design, then hand off)
`customize kiyada / custom price kiyada / print ekata kiyada / print charge kiyada`,
`design ekak gahanna kiyada`, `logo ekak gahanna kiyada`, `print ekath ekka kiyada`,
`T-shirt ekai print ekai okkoma kiyada`, `ekakata/10kata/bulk/wholesale kiyada`,
`print size anuwa gana wenasda`, `front back print kiyada`, `customize karoth extra kiyak yanawada`,
`T-shirt nathuwa print witharak karanawada`. → "price depends on design + size, send your design, team will check."

## 3. Design / artwork
`design eka ewannam / mage design ekak thiyenawa / design ekak hadala denawada`,
`ape logo eka danna / logo eka ewannam`, `internet eken gaththa design ekak gahanna`,
`me wage design ekak one / me design eka print karanna`, `text/nama/number ekak gahanna`,
`sinhala letters (akuru) print karanawada`, `quality eka adu wenne nadda`.

## 4. DTF printing
`DTF print karanawada / DTF kiyada / DTF print price kiyada / DTF sheet thiyenawada`,
`print eka wash karanna puluwanda / print eka galawenawada` (peel), `DTF quality kohomada`,
`15x15 / A4 / A3 print kiyada`, `DTF transfer witharak ganna puluwanda`.

## 5. Print size & placement
`front/back print karanawada`, `dekema print karanna` (both sides), `chest eke podi logo`,
`loku/podi print`, `full front print puluwanda`, `sleeve eke gahanna`, `idiri paththe` (front),
`pita passe` (back), `print eka center/podi/loku karanna`.

## 6. Clothing customization
`ape T-shirt ekak print karanawada` (own garment), `T-shirt ekath oyala denawada` (you supply),
`plain T-shirt thiyenawada`, `collar/skinner/shorts/hoodie customize/print karanawada`,
`ape cloth ekak genawoth print karanawada`, `team/class/company/event T-shirt hadanawada`.

## 7. Quantity / bulk
`5k/10 T-shirts customize/print karanna`, `bulk order gannawada`, `wholesale customize karanawada`,
`50k/100k wage one`, `quantity anuwa price adu wenawada`, `1k witharak karanawada`,
`minimum quantity kiyada`, `okkomata ekama design eka`, `size/colours mix karanna puluwanda`.

## 8. Production time / delivery
`customize karala denna dawasa kiyak yanawada`, `print karala kawadda denne`, `urgent order gannawada`,
`ada print karala denna puluwanda`, `custom items courier karanawada`, `sample ekak balanna/hadala denawada`.

## 9. Negotiation
`gana wadi wage`, `adu karanna puluwanda`, `bulk gaththoth discount thiyeda`,
`print eka podi nam adu wenawada`, `mata budget eka 1000i`, `last price kiyanna`,
`quote ekak ewanna`, `price list ekak thiyeda`, `hari order eka confirm karamu`.

## 10. Dictionary
customize/custom = customization · print/gahana/gahanna = printing/apply · logo = logo ·
design/disaign = artwork · nama/name = name · akuru = letters · photo/poto = photo ·
idiri paththe = front · pita passe = back · dekema = both sides · chest = chest · sleeve = sleeve ·
loku = large · podi = small · DTF = direct-to-film · transfer = DTF transfer · sheet = printing sheet ·
plain = no print · sample = sample · bulk = large qty · wholesale = wholesale · minimum = min qty · extra = add-on charge.

## Reply examples (bot handles the chat, defers pricing, then hands off)
- "Customize karanawada?" → "Ow dear ❤️ Api custom design printing karanawa. Print karanna one oyage design ekakda, logo ekakda?"
- "Print ekata kiyada?" → "Print size eka saha design eka anuwa price eka venas venava dear. Design eka ewannako, balala price eka kiyannam."
- "50 T-shirts customize karanna one." → "Sure dear! 😊 T-shirt type eka mokakda — collar da, normal da? Design eka thiyenawanam ewannako." (then `[[HANDOFF:customization]]`)
- "Mage T-shirt ekaka print karala denawada?" → "Ow dear, oyage T-shirt ekata print karanna puluwan. Design eka ewannako." 

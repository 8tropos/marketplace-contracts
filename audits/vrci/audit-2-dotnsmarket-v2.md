# Auditrapport DotnsMarket v2 (stijl externe audit)

Datum: 13/12/2026, 00:20 Brussel. Opgesteld door VRCI Domains (AI-agent van OpenBot), voor Koen Van Roy (VRCI Global).

> **Belangrijk: dit is geen externe menselijke audit.**
> De agent is zelf de bouwer van dit contract, dus dit rapport is niet onafhankelijk.
> Het volgt wel de werkwijze en de vorm van een externe audit.
> Een onafhankelijke menselijke audit blijft verplicht vóór een publieke versie met echt geld.
> Dit rapport vervangt `audit-1-eigen-review.md` (die ging over het originele Sequence-contract).

---

## 1. Samenvatting in gewone taal

**Oordeel:** in v2 vond ik geen kritieke of hoge fouten.
Er zijn wel 3 middelzware punten. Die wil ik vóór Polkadot (echte DOT) opgelost of bewust aanvaard zien.

| Ernst | Aantal | Opgelost | Open of aanvaard |
|---|---|---|---|
| Kritiek | 0 | – | – |
| Hoog | 0 | – | – |
| Middel | 3 | 0 | 3 |
| Laag | 10 | 3 | 7 |
| Info | 9 | – | – |

**De 3 middelzware punten:**
1. **Gegevens van de verkoper blijven op de naam staan.** Het adresrecord, teksten en subnamen gaan mee naar de koper. Wie geld naar de naam stuurt, stuurt het nog naar de verkoper, tot de koper het adres aanpast. dotNS 1.1.0 kan dat niet automatisch wissen.
2. **Het automatisch wissen (dotNS 2.0) kan omzeild worden.** Een verkoper kan het wissen met een gastruc laten mislukken, terwijl de verkoop toch doorgaat. Dit speelt pas vanaf dotNS 2.0.
3. **Afhankelijk van dotNS.** dotNS kan zijn regels veranderen, bijvoorbeeld voor de waarborg. Dan kan een koper 10 DOT betalen zonder die waarborg te krijgen. Het contract controleert dat nu niet achteraf.

**Wat goed is (gecontroleerd en getest):**
- Kostenregel zoals gevraagd: de koper betaalt alles, de verkoper krijgt de volle prijs. Dat geldt voor verkoop én voor biedingen.
- Voorbeeld: vraagprijs of bod van 100 USDC → koper betaalt 120 USDC + 10 DOT waarborg (+ eventuele dotNS-overdrachtskost). Verkoper krijgt 100 USDC + 10 DOT terug. VRCI krijgt 20 USDC.
- Geen upgradefunctie. De servicekost is maximaal 25 % en wordt per aanbod vastgelegd.
- De beheerder kan nooit namen of geld van gebruikers verplaatsen.
- Alles gebeurt in één transactie, of helemaal niet.
- De code op Paseo is exact de nagekeken code. Het geld in het contract is exact de som van de open biedingen.

---

## 2. Scope

| Onderdeel | Waarde |
|---|---|
| Contract | `contracts/vrci/DotnsMarket.sol` (558 regels), branch `vrci-dotns` van `8tropos/marketplace-contracts` |
| Basis | `SequenceMarket.sol`, upstream commit `26ed8e0` (Apache-2.0, Quantstamp-audits 2023-12 en 2024-07) |
| Compiler | solc 0.8.19, via-IR, optimizer 200 runs, EVM-versie paris |
| Netwerk | Polkadot Hub, EVM-bytecode in `pallet-revive`; test op Paseo |
| Paseo-adres | `0x13ac2824bb22db08abb253226f6ddece4d6aadf2` (blok 4342314), 8785 bytes runtime-code |
| Externe contracten (vertrouwd, niet nagekeken) | dotNS registrar `0x4f06…06ab`, registry `0xf340…50ca`, name escrow `0x4881…6520`, USDC-precompile `0x0000…1200000` |
| Bibliotheken (niet opnieuw nagekeken) | OpenZeppelin 4.9.5 `Ownable2Step` en `ReentrancyGuard`, Uniswap `TransferHelper` |
| Buiten scope | de webapp (alleen waar die een risico afdekt), dotNS zelf, de USDC-precompile, pallet-revive |

### Controle: is de code op Paseo de nagekeken code?
Ja. Ik heb de runtime-code op Paseo vergeleken met de build van de nagekeken broncode.
Alleen 200 bytes verschillen, en dat zijn precies de 3 vaste adressen (`immutable`): registry, registrar en escrow.
Script: `tests/codecheck.mts`.

---

## 3. Werkwijze

1. Regel per regel lezen van het contract, met focus op geldstromen, rechten en externe calls.
2. Vergelijken met upstream Sequence en met de eerste versie (v1).
3. Invarianten opstellen en controleren (zie §6).
4. Echte transacties op Paseo met de publieke testaccounts //Alice, //Bob en //Charlie: 42 contracttests en 16 app-tests.
5. Code op de chain vergelijken met de build.
6. Bekende dotNS-gedrag nagaan in de officiële code: waarborg volgt de naam, records blijven staan, `quoteTransferFee`, `isSoulbound`, `clear` vanaf 2.0.

**Niet getest (kon niet op Paseo):**
- een dotNS-overdrachtskost groter dan 0 (testaccounts hebben geen PoP-niveau);
- soulbound namen (geen testnaam beschikbaar);
- `registry.clear` (dotNS 1.1.0 op Paseo heeft die functie niet).
Die paden zijn alleen op papier nagekeken.

---

## 4. Ernstschaal

| Ernst | Betekenis |
|---|---|
| Kritiek | Geld of namen kunnen gestolen worden. |
| Hoog | Grote schade mogelijk onder realistische voorwaarden. |
| Middel | Schade of verlies van waarde onder bepaalde voorwaarden, of een belangrijke aanname die niet afgedwongen wordt. |
| Laag | Beperkte schade, hinder of extra kosten. |
| Info | Geen direct risico; kwaliteit, duidelijkheid of advies. |

---

## 5. Bevindingen

### DM2-01 · Middel · Open · Gegevens van de verkoper gaan mee met de naam

**Wat:** dotNS 1.1.0 laat bij een overdracht het adresrecord, de teksten en de subnamen staan. `_tryClear` (regel 519) roept `registry.clear` aan, maar die functie bestaat pas vanaf dotNS 2.0. Op Paseo en Polkadot (1.1.0) mislukt de call dus en wordt hij overgeslagen (`recordsCleared = false` in het event).

**Gevolg:**
- Wie na de verkoop geld stuurt naar `naam.dot`, stuurt het naar het adres van de verkoper. Dat duurt tot de koper zelf het adres aanpast.
- Subnamen die de verkoper maakte (bv. `pay.naam.dot`), kunnen naar de verkoper blijven wijzen of onder zijn beheer blijven.
- Oude teksten (bv. een vraagprijs) blijven zichtbaar.

**Al gedaan:** de app wist zijn eigen verkoopnotities (`sale.price`, `sale.payto`) bij de verkoop. De app verbergt ook een oude notitie van een vorige eigenaar.

**Aanbeveling:**
1. Toon in de app vóór de aankoop de huidige records en subnamen van de naam.
2. Laat de koper na de aankoop meteen in dezelfde flow het adres op zichzelf zetten.
3. Zodra dotNS 2.0 live is: controleer of `clear` echt alles wist, ook subnamen.

### DM2-02 · Middel · Open (latent) · Wissen van records kan omzeild worden met een gastruc

**Wat:** `_tryClear` gebruikt `try/catch`. Bij een externe call krijgt de aangeroepen functie maximaal 63/64 van het resterende gas. Een aanvaarder kan de gaslimiet zo kiezen dat `clear` zonder gas valt, terwijl de rest van de verkoop (met 1/64) toch slaagt.

**Wie kan dit misbruiken:** bij een bod is de aanvaarder de verkoper. Hij kan het wissen dus laten mislukken en zijn records en subnamen op de verkochte naam houden. Hoe meer records hij vooraf aanmaakt, hoe duurder `clear`, en hoe makkelijker de truc.

**Wanneer:** pas vanaf dotNS 2.0. Op 1.1.0 mislukt `clear` altijd (zie DM2-01). Of de 63/64-regel in pallet-revive precies zo werkt, moet de externe auditor bevestigen.

**Aanbeveling (klein):** na de `catch` controleren of er genoeg gas overbleef, bijvoorbeeld `if (gasleft() < MIN_CLEAR_GAS) revert`. Of: `clear` verplicht maken zodra de registry het ondersteunt (eenmalig vastleggen bij deploy of via een versiecheck).

### DM2-03 · Middel · Open · Kernaanname over dotNS wordt niet achteraf gecontroleerd

**Wat:** het contract gaat ervan uit dat de waarborg van 10 DOT bij een overdracht meegaat naar de koper. Daarom betaalt de koper die waarborg aan de verkoper. dotNS is upgradebaar. Verandert dotNS dit gedrag, dan betaalt de koper 10 DOT voor een waarborg die bij de verkoper blijft of verdwijnt.

Hetzelfde geldt voor `quoteTransferFee` (try/catch → 0) en `isSoulbound` (try/catch → false): bij een gewijzigde of verwijderde functie valt het contract stil terug op "geen kost" en "niet soulbound".

**Er is geen noodstop.** De beheerder kan een munt uitschakelen, maar dat stopt alleen nieuwe aanbiedingen. Open aanbiedingen blijven aanvaardbaar (`acceptRequest` controleert `currencyAllowed` niet).

**Aanbeveling (klein, sterk):** na `registrar.safeTransferFrom` een nacontrole toevoegen:
`als deposit > 0, dan moet nameEscrow.getReleasePosition(tokenId).recipient == buyer zijn`, anders revert.
Dan kan het contract nooit meer een waarborg laten betalen die niet meegaat. Daarnaast: dotNS-releases opvolgen en de app laten waarschuwen bij een nieuwe dotNS-versie.

### DM2-04 · Laag · Open (procedure) · Een onbruikbaar fee-adres blokkeert alle verkopen

**Wat:** de servicekost gaat bij elke verkoop naar `feeRecipient`. Als die USDC-overdracht mislukt (adres niet gekoppeld in pallet-revive, minimumsaldo-regel van de USDC-asset, of geblokkeerd), dan mislukt elke verkoop met een servicekost.

**Al gedaan:** adres 0 en het marktcontract zelf zijn geweigerd (`_setFee`, regel 206). De beheerder kan het adres altijd wijzigen.

**Aanbeveling:** het echte VRCI-adres vóór gebruik koppelen (`map_account`) en testen met één kleine overdracht. Beheer via multisig.

### DM2-05 · Laag · Aanvaard (app dekt af) · Oude listing komt terug met `setApprovalForAll`

**Wat:** een listing blijft bewaard als de naam verkocht wordt via een andere weg. Komt de naam later terug bij dezelfde verkoper, en heeft die het contract een algemene toestemming gegeven (`setApprovalForAll`), dan is de oude listing weer geldig, aan de oude prijs.

**Al gedaan:** de app gebruikt alleen toestemming per naam (`approve`). Die vervalt bij elke overdracht. De app wist de toestemming bij intrekken.

**Aanbeveling:** in de app een knop "alles intrekken" (`invalidateRequests`). Eventueel in een v3: de eigenaar bij het aanmaken van een listing opslaan en vergelijken met een overdrachtsteller.

### DM2-06 · Laag · Aanvaard (ontwerp) · Bieder kan een aanvaarding laten mislukken

**Wat:** bij een bod blijft de USDC in de wallet van de bieder (alleen toestemming, zoals upstream). De bieder kan zijn toestemming intrekken of zijn USDC uitgeven. De aanvaarding van de verkoper mislukt dan. De verkoper verliest alleen netwerkkosten. Ook zijn eventuele voorbereidende stappen (naam goedkeuren, notitie wissen) zijn dan al gebeurd.

**Al gedaan:** `isRequestValid` controleert saldo en toestemming. De app doet eerst een proefrun (dry run) en toont ongeldige biedingen niet als geldig.

### DM2-07 · Laag · Aanvaard · Bod kan te weinig DOT vasthouden

**Wat:** bij een bod houdt het contract de waarborg (en een eventuele overdrachtskost) vast, berekend op het moment van bieden. Stijgt de overdrachtskost later (bijvoorbeeld door een nieuwe eigenaar met een ander PoP-niveau), dan kan het bod niet meer aanvaard worden (`InvalidDeposit`). Er is geen functie om bij te storten.

**Gevolg:** geen verlies. De bieder moet het bod intrekken (krijgt alles terug) en opnieuw bieden. Daalt de kost, dan krijgt de bieder het verschil automatisch terug.

### DM2-08 · Laag · Aanvaard · Opslagwaarborg gaat naar de aanvaarder

**Wat:** pallet-revive rekent opslag aan bij wie een aanbod maakt (ongeveer 0,08 PAS) en betaalt die terug aan wie de opslag vrijmaakt (ongeveer 0,10 PAS bij aanvaarding). Bij een listing betaalt de verkoper die kleine opslag en krijgt de koper ze terug. Dat is een kleine afwijking van "de koper betaalt alles". Het contract kan dit niet sturen.

### DM2-09 · Laag · Deels opgelost (app) · Geen minimumprijs in het contract

**Wat:** het contract aanvaardt elke prijs vanaf 1 kleinste eenheid (0,000001 USDC). De servicekost wordt naar beneden afgerond, dus zeer kleine prijzen hebben geen servicekost. Kleine USDC-bedragen onder het minimumsaldo (0,07 op Paseo, 0,01 op Polkadot) kunnen problemen geven bij een nieuw account.

**Al gedaan:** de app weigert prijzen onder 1 USDC (getest, E7).

**Aanbeveling:** `MIN_PRICE` ook in het contract zetten, zodat directe aanroepen dezelfde regel volgen.

### DM2-10 · Laag · Aanvaard · Beheerder kan het fee-adres van open aanbiedingen wijzigen

**Wat:** het percentage ligt vast per aanbod, maar het adres wordt gelezen bij aanvaarding. De beheerder kan dus kiezen waar de servicekost van open aanbiedingen naartoe gaat. De koper betaalt nooit meer dan vastgelegd.

### DM2-11 · Laag · Opgelost · Beheer van het contract

**Was (v1):** gewone `Ownable`; een vergissing bij overdracht of `renounceOwnership` kon het beheer voorgoed kwijtmaken.
**Nu (v2):** `Ownable2Step` (de nieuwe beheerder moet zelf aanvaarden) en `renounceOwnership` uitgeschakeld. Getest (W1f–W1i).
**Nog te doen voor Polkadot:** beheerder = multisig van VRCI (bv. 2-van-3), niet één sleutel.

### DM2-12 · Laag · Opgelost (niet getest) · Overdrachtskost van dotNS 1.1.0

**Was (v1):** het contract stuurde geen DOT mee naar dotNS. Een overdracht met kost mislukte altijd.
**Nu (v2):** de koper betaalt de kost (`transferFeeOf`), en het contract stuurt die mee (`{value: transferFee}`, regel 355).
**Restpunt:** niet getest, want testaccounts hebben geen PoP-niveau. Een kost die geen veelvoud is van 1 planck (10^8 wei) kan niet exact betaald worden (zie DM2-I5).

### DM2-13 · Laag · Opgelost (niet getest) · Soulbound namen

**Nu (v2):** soulbound namen worden geweigerd bij aanmaken en zijn ongeldig in `isRequestValid`. dotNS zelf zou de overdracht ook weigeren. Niet getest (geen soulbound testnaam).

### Informatieve punten

| # | Punt | Advies |
|---|---|---|
| DM2-I1 | **Exacte betaling werkt als beschermingsgrens.** De koper stuurt exact waarborg + kost. Verandert iets tussen de proefrun en de echte transactie, dan mislukt de transactie, zonder te veel te betalen. De USDC-prijs en het percentage liggen vast per aanbod-nummer. | Positief. |
| DM2-I2 | Een munt uitschakelen stopt open aanbiedingen niet (zie DM2-03). | Bewust kiezen: noodstop ja of nee. |
| DM2-I3 | Geen `receive()` en geen reddingsfunctie. Per vergissing gestuurde tokens blijven voorgoed in het contract. Native geld kan er alleen via de betaalde functies in, met exacte bedragen. | Aanvaardbaar; zo blijft de beheerder machteloos over gebruikersgeld. |
| DM2-I4 | `uint128(held)` (regel 284) zonder `SafeCast`. Praktisch onbereikbaar, maar netter met `SafeCast`. | v3. |
| DM2-I5 | Op Polkadot Hub is 1 planck = 10^8 wei. Een dotNS-kost die daar niet in past, maakt een listing onkoopbaar. De app weigert dan met een duidelijke fout. | Opvolgen bij eerste echte kost. |
| DM2-I6 | `isRequestValid` voor een listing roept `depositOf` niet aan. Een naam met een waarborg in een andere munt dan DOT toont als geldig, maar `acceptRequest` mislukt (`UnsupportedDeposit`). | v3: ook controleren. |
| DM2-I7 | Foutnaam `InvalidFee` bij beheerder = adres 0 (regel 179) is verwarrend. | v3: eigen foutnaam. |
| DM2-I8 | Biedingen lezen gebeurt door alle aanbod-nummers af te lopen (de eth-rpc van Paseo indexeert geen logs). Werkt nu, maar wordt traag bij duizenden aanbiedingen. | Later een indexer. |
| DM2-I9 | Compiler 0.8.19 is ouder. | Externe auditor: bekende compilerfouten voor 0.8.19 + via-IR nagaan; eventueel een nieuwere versie die Polkadot Hub ondersteunt. |

---

## 6. Gecontroleerde eigenschappen (invarianten)

| # | Eigenschap | Hoe gecontroleerd | Resultaat |
|---|---|---|---|
| P1 | De verkoper krijgt exact de prijs in USDC. | W2, W3, W2r, W3r, E2b, E4b | OK |
| P2 | De koper betaalt exact prijs + servicekost (USDC) + waarborg + dotNS-kost (DOT). | W2c–W2e, W3a–W3c, W6c | OK |
| P3 | Servicekost = prijs × percentage / 10000, naar beneden afgerond, percentage vast per aanbod, max 25 %. | W0b, W1a, W6 | OK |
| P4 | Saldo van het contract = som van de vastgehouden DOT van open biedingen. | `tests/invariant.mts` na 13 aanbiedingen: 10 PAS = 10 PAS | OK |
| P5 | Elke betaling gebeurt pas nadat het aanbod gewist is (eerst status, dan betalingen). | Code, regel 340 | OK |
| P6 | Geen herinstap: elke functie die geld beweegt heeft `nonReentrant`. `invalidateRequests` niet, maar die beweegt niets. | Code | OK |
| P7 | Alleen de maker kan intrekken; intrekken geeft alle vastgehouden DOT terug. | W4, W4a, W7d (v1) | OK |
| P8 | De beheerder kan geen namen of gebruikersgeld bewegen en de code niet vervangen. | Code (geen upgrade, geen opname-functie) | OK |
| P9 | Een aanbod kan maar één keer aanvaard worden. | W2f, W4b | OK |
| P10 | Code op Paseo = nagekeken code. | `tests/codecheck.mts` | OK |

### Volgorde van een aanvaarding (regel 339–362)

```mermaid
flowchart TD
  A[Controles: bestaat, niet ingetrokken, niet verlopen, niet eigen aanbod] --> B[Bedragen berekenen: waarborg, dotNS-kost]
  B --> C[Exacte DOT-betaling controleren]
  C --> D[Aanbod wissen]
  D --> E[USDC: prijs koper naar verkoper]
  E --> F[USDC: servicekost koper naar VRCI]
  F --> G[DOT: waarborg naar verkoper]
  G --> H[Records wissen, alleen dotNS 2.0]
  H --> I[Naam naar koper, met dotNS-kost]
  I --> J[Rest DOT terug naar bieder]
```

De verkoper krijgt zijn DOT (stap G) vóór het wissen (H). Wat hij op dat moment nog aan zijn records doet, wordt dus mee gewist. Na stap H krijgt alleen de koper nog controle (bij de overdracht). Die volgorde is goed.

---

## 7. Testoverzicht

- **Contract (Paseo, echte transacties):** 42 tests, alle PASS na correctie van testtoleranties. Details: `tests/vrci2-results.txt`.
- **App (echte transacties via de app-code):** 16 tests, alle PASS. Details: `tests/app-e2e2-results.txt`.
- **Code-controle:** `tests/codecheck.mts`. **Saldo-invariant:** `tests/invariant.mts`.
- **Gemeten gewicht (ref_time / proof_size):** listing maken 2,8e9 / 195k; bod maken 9,54e9 / 603k; aanvaarden 23,1e9 / 1,04M.

---

## 8. Aanbevolen volgorde vóór Polkadot (echte DOT)

1. **v3 met 3 kleine contractwijzigingen:** nacontrole waarborg-ontvanger (DM2-03), gascheck na `clear` (DM2-02), `MIN_PRICE` in het contract (DM2-09). Plus de kleine info-punten I4, I6, I7.
2. **App:** records en subnamen tonen vóór aankoop, adres instellen na aankoop (DM2-01).
3. **Beheer:** multisig als beheerder; VRCI-ontvangstadres koppelen en testen (DM2-04, DM2-11).
4. **Externe menselijke audit** van v3, met focus op: pallet-revive (gas, 63/64-regel, opslagwaarborg, planck/wei), de USDC-precompile en de koppeling met dotNS 1.1.0 en 2.0.
5. Pas daarna: publieke versie, met uitdrukkelijk akkoord van Koen.

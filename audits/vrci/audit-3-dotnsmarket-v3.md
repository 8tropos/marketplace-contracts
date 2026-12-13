# Auditrapport DotnsMarket v3 (stijl externe audit)

Datum: 13/12/2026, 01:00 Brussel. Opgesteld door VRCI Domains (AI-agent van OpenBot), voor VRCI Global.

> **Belangrijk: dit is geen externe menselijke audit.**
> De agent is zelf de bouwer van dit contract, dus dit rapport is niet onafhankelijk.
> Het volgt wel de werkwijze en de vorm van een externe audit.
> Een onafhankelijke menselijke audit blijft verplicht vóór een publieke versie met echt geld.
> Dit rapport bouwt verder op `audit-2-dotnsmarket-v2.md`.

---

## 1. Samenvatting in gewone taal

**Oordeel:** in v3 vond ik geen kritieke, hoge of middelzware fouten die nog open staan in het contract.
Van de 3 middelzware punten uit v2 zijn er 2 opgelost in het contract. Het derde (gegevens van de verkoper) is deels opgelost in de app: sinds 13 dec 2026 gaat het adres van de naam in dezelfde handtekening naar de koper. Website-link, teksten en subnamen kan pas dotNS 2.0 wissen; daarvoor blijft een waarschuwing.

| Ernst | Aantal | Opgelost | Deels | Open of aanvaard |
|---|---|---|---|---|
| Kritiek | 0 | – | – | – |
| Hoog | 0 | – | – | – |
| Middel | 3 | 2 | 1 | 0 |
| Laag | 14 | 6 | 0 | 8 |
| Info | 10 | – | – | – |

**Nieuw in v3:**
1. **Servicekost met staffel.** De koper betaalt 20 % op het eerste deel van de prijs. Voor hogere delen daalt het percentage. Het werkt zoals belastingschijven: elk deel van de prijs betaalt het percentage van zijn schijf.
2. **Nacontroles na de overdracht.** Het contract controleert dat de koper echt eigenaar is en dat de waarborg echt naar de koper ging. Zo niet, dan wordt alles teruggedraaid.
3. **Gascheck bij het wissen van records.** De gastruc uit v2 werkt niet meer (getest met een nagebootste dotNS 2.0).
4. **Noodstop.** De beheerder kan nieuwe aanbiedingen en aanvaardingen stilzetten. Intrekken werkt altijd, dus niemand zit vast met zijn geld.
5. **Minimumprijs in het contract** (nu 1 USDC).
6. **Eén listing per naam en toestemming per naam.** Een oude listing kan niet meer terugkomen.

**Staffel zoals nu op Paseo:**

| Deel van de prijs (USDC) | Percentage |
|---|---|
| 0 tot 10.000 | 20 % |
| 10.000 tot 100.000 | 10 % |
| 100.000 tot 1.000.000 | 5 % |
| 1.000.000 tot 10.000.000 | 2,5 % |
| boven 10.000.000 | 1 % |

| Prijs | Servicekost | Werkelijk % | Koper betaalt (USDC) |
|---|---|---|---|
| 1.000 | 200 | 20 % | 1.200 |
| 10.000 | 2.000 | 20 % | 12.000 |
| 100.000 | 11.000 | 11 % | 111.000 |
| 1.000.000 | 56.000 | 5,6 % | 1.056.000 |
| 10.000.000 | 281.000 | 2,81 % | 10.281.000 |
| 50.000.000 | 681.000 | 1,36 % | 50.681.000 |

Bovenop de USDC betaalt de koper altijd de 10 DOT waarborg (die gaat naar de verkoper) en een eventuele dotNS-overdrachtskost.
Alle bedragen zijn op Paseo nagerekend met `feeFor` van het contract.

---

## 2. Scope

| Onderdeel | Waarde |
|---|---|
| Contract | `contracts/vrci/DotnsMarket.sol` (682 regels), branch `vrci-dotns` van `8tropos/marketplace-contracts` |
| Basis | `SequenceMarket.sol`, upstream commit `26ed8e0` (Apache-2.0, Quantstamp-audits 2023-12 en 2024-07) |
| Compiler | solc 0.8.19, via-IR, optimizer 200 runs, EVM-versie paris |
| Netwerk | Polkadot Hub, EVM-bytecode in `pallet-revive`; test op Paseo |
| Paseo-adres | `0xab0bf1a419c1224395e184e62f13b12895bd02d7` (blok 4343247), 11096 bytes runtime-code |
| Testmarkt met nagebootste dotNS | markt `0x3e15baf02a7125b04178fe3432360cdc1fbfb592` met `mocks/DotnsMocks.sol` (registrar, registry met `clear`, escrow) |
| Externe contracten (vertrouwd, niet nagekeken) | dotNS registrar `0x4f06…06ab`, registry `0xf340…50ca`, name escrow `0x4881…6520`, USDC-precompile `0x0000…1200000` |
| Bibliotheken (niet opnieuw nagekeken) | OpenZeppelin 4.9.5 `Ownable2Step`, `ReentrancyGuard`, `SafeCast`; Uniswap `TransferHelper` |
| Buiten scope | de webapp (alleen waar die een risico afdekt), dotNS zelf, de USDC-precompile, pallet-revive |

### Controle: is de code op Paseo de nagekeken code?
Ja. De runtime-code op Paseo is vergeleken met de build van de nagekeken broncode.
Er verschillen 220 bytes, in 11 blokken van 20 bytes. Dat zijn precies de 3 vaste adressen (`immutable`): registry, registrar en escrow.
Script: `tests/codecheck3.mts`.

---

## 3. Werkwijze

1. Regel per regel lezen, met focus op de nieuwe code: staffel, nacontroles, gascheck, noodstop, minimumprijs, `latestListing`.
2. Vergelijken met v2 (zie `VRCI-CHANGES.md`).
3. Invarianten opnieuw controleren (zie §6).
4. Echte transacties op Paseo met de publieke testaccounts //Alice, //Bob en //Charlie.
5. Paden die met de echte dotNS 1.1.0 niet te testen zijn, getest met een nagebootste dotNS (mocks): overdrachtskost, soulbound, `clear`, gastruc, een waarborg die niet meegaat, een overdracht die niet gebeurt.
6. Code op de chain vergelijken met de build.

**Nog altijd niet getest op de echte dotNS:** overdrachtskost > 0, soulbound namen en `registry.clear`. Die paden zijn nu wel getest met mocks, maar een mock is geen echte dotNS.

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

### 5.1 Punten uit v2: wat is er nu mee?

| # | Ernst | Status v3 | Wat er veranderde | Test |
|---|---|---|---|---|
| DM2-01 Gegevens verkoper gaan mee | Middel | **Opgelost voor het adres (app, 13 dec 2026)**; rest: waarschuwing | Het adres van de naam gaat mee in dezelfde handtekening (`batch_all`) als de verkoop. Koop: na de overdracht zet de koper het adres op zichzelf (`setAddress`, en `setResolver` als de verkoper een andere resolver koos), en op keuze ook zijn hoofdnaam (`claimReverseRecord`). Bod aanvaarden: de verkoper zet het adres op de bieder vóór de overdracht. Wijst de naam naar zijn eigenaar (reverse resolver, standaard), dan is geen extra stap nodig. Mislukt één deel, dan draait de hele handtekening terug, ook de adreswijziging. Website-link, teksten en subnamen blijven op dotNS 1.1.0 staan: daar blijft de waarschuwing. | `tests/app-e2e4-results.txt` (G1–G10, 14/14 PASS) en terugdraai-bewijs P2 |
| DM2-02 Gastruc bij `clear` | Middel | **Opgelost** | `_tryClear` meet het gas vóór de call. Mislukt `clear` en is er daarna minder dan 1/32 over, dan stopt alles (`InsufficientGas`). | C19, C20 |
| DM2-03 Aanname over dotNS niet gecontroleerd | Middel | **Opgelost** | Na de overdracht: de koper moet eigenaar zijn (`TransferNotDone`) en de waarborg moet op naam van de koper staan, niet vrijgegeven (`DepositNotMoved`). Plus een noodstop. | C13, C14, B7–B10 |
| DM2-04 Onbruikbaar fee-adres blokkeert verkopen | Laag | Open (procedure) | Geen wijziging. Het VRCI-adres moet vóór gebruik gekoppeld en getest worden. | – |
| DM2-05 Oude listing komt terug | Laag | **Opgelost** | Een listing vraagt nu toestemming per naam (`getApproved`); een algemene toestemming telt niet. Een nieuwe listing vervangt de oude (`latestListing`, fout `Superseded`). | B4, B5, B11 |
| DM2-06 Bieder kan aanvaarding laten mislukken | Laag | Aanvaard (ontwerp) | Geen wijziging. | – |
| DM2-07 Bod houdt te weinig DOT vast | Laag | Aanvaard | Geen wijziging; getest dat een gestegen kost geweigerd wordt en een gedaalde kost terugbetaald. | C5–C8 |
| DM2-08 Opslagwaarborg gaat naar de aanvaarder | Laag | Aanvaard | Geen wijziging (pallet-revive). | – |
| DM2-09 Geen minimumprijs | Laag | **Opgelost** | `minPrice` in het contract (nu 1 USDC), nooit 0. | A, B1 |
| DM2-10 Beheerder kan fee-adres van open aanbiedingen wijzigen | Laag | Aanvaard | Geen wijziging. Het bedrag ligt vast, alleen de bestemming kan veranderen. | – |
| DM2-11 Beheer | Laag | Opgelost | Zoals v2. Multisig blijft nodig voor Polkadot. | A |
| DM2-12 Overdrachtskost dotNS 1.1.0 | Laag | **Opgelost, nu getest (mock)** | Verkoper krijgt exact de waarborg, dotNS exact de kost. | C1–C4, C8 |
| DM2-13 Soulbound namen | Laag | **Opgelost, nu getest (mock)** | Geweigerd bij aanmaken, ongeldig als het later gebeurt. | C9–C12 |
| DM2-I4 `uint128` zonder SafeCast | Info | Opgelost | `SafeCast` voor `fee` en `held`. | C18 |
| DM2-I6 `isRequestValid` controleert waarborg niet | Info | Opgelost | Listing roept nu ook `nativeDueFor` aan. | C15–C17 |
| DM2-I7 Verwarrende foutnaam | Info | Opgelost | Eigen fout `InvalidOwner`. | A |

### 5.2 Nieuwe bevindingen v3

### DM3-01 · Laag · Aanvaard (ontwerp) · De beheerder kan de staffel wijzigen

**Wat:** de beheerder kan de staffel op elk moment veranderen met `setFeeSchedule`. Grenzen in de code, die niemand kan omzeilen:
- elk percentage is maximaal 25 % (`MAX_FEE_BPS = 2500`);
- maximaal 8 schijven;
- een percentage mag nooit hoger zijn dan dat van de schijf ervoor (de kost kan dus alleen dalen naarmate de prijs stijgt);
- de laatste schijf loopt open tot het maximum.

**Bescherming:** de servicekost wordt bij het aanmaken berekend en als bedrag opgeslagen. Een wijziging raakt nooit een open listing of bod (getest, B3).

**Restrisico:** bij een listing ziet de verkoper in de app de kost van dat moment. Wijzigt de beheerder de staffel net vóór de transactie van de verkoper, dan krijgt de listing de nieuwe kost. De verkoper krijgt nog altijd de volle prijs; de koper ziet het vaste bedrag vóór hij koopt. Bij een bod kan dit niet: de bieder geeft toestemming voor precies prijs + kost, en een hogere kost wordt geweigerd.

**Aanbeveling:** beheer via multisig; staffelwijzigingen vooraf aankondigen. Eventueel een vertraging (timelock) op `setFeeSchedule`.

### DM3-02 · Laag · Aanvaard · De noodstop houdt open aanbiedingen tegen

**Wat:** met `setPaused(true)` kan niemand nog aanmaken of aanvaarden. De beheerder kan zo alle handel stilleggen, ook lang.

**Bescherming:** intrekken (`cancelRequest`) werkt altijd. Een bieder krijgt zijn vastgehouden DOT dus altijd terug (getest, B10). De beheerder kan nooit geld of namen verplaatsen.

**Aanbeveling:** multisig; een publieke afspraak over wanneer de noodstop gebruikt wordt (bv. een nieuwe dotNS-versie).

### DM3-03 · Laag · Aanvaard · Afronding van de servicekost

**Wat:** `feeFor` telt alle schijven op en deelt één keer door 10.000, naar beneden afgerond. Het verschil is hoogstens 1 kleinste eenheid (0,000001 USDC), in het voordeel van de koper. De app rekent exact hetzelfde (getest, E12).

### DM3-04 · Info · Bovengrens van de servicekost

**Wat:** de kost wordt als `uint96` opgeslagen. Dat is maximaal ongeveer 79 miljard miljard USDC. Een hogere kost geeft een nette fout (`SafeCast`, getest C18). Praktisch onbereikbaar.

### DM3-05 · Info · 63/64-regel in pallet-revive nog te bevestigen

**Wat:** de gascheck (DM2-02) steunt op de EVM-regel dat een externe call hoogstens 63/64 van het resterende gas krijgt. Test C19 toont dat de truc niet werkt: met 20 % tot 96 % van het nodige gewicht mislukt de hele verkoop, met 100 % slaagt ze inclusief het wissen. Niet nagegaan: of de mislukking telkens van `InsufficientGas` komt of van een gewone gastekort-fout. Beide zijn veilig (de verkoop gaat niet door), maar de externe auditor moet de regel in pallet-revive bevestigen.

### DM3-06 · Info · Een verkoper kan `clear` duur maken (dotNS 2.0)

**Wat:** met veel records of subnamen kan `clear` zoveel gas vragen dat een verkoop niet meer in één blok past. Dan mislukt de verkoop; niemand verliest geld, alleen netwerkkosten. Speelt pas vanaf dotNS 2.0.

### DM3-07 · Info · Kost voor de USDC-toestemming

**Wat:** pallet-assets houdt een kleine waarborg vast (ongeveer 0,01 PAS) zolang een USDC-toestemming open staat. Die komt terug als de toestemming opgebruikt is. Dat verklaart het kleine verschil in test B16. Geen marktgeld.

### Informatieve punten die blijven uit v2

| # | Punt | Advies |
|---|---|---|
| DM2-I1 | Exacte betaling werkt als beschermingsgrens. | Positief. |
| DM2-I3 | Geen `receive()` en geen reddingsfunctie. | Aanvaardbaar. |
| DM2-I5 | 1 planck = 10^8 wei; een dotNS-kost die daar niet in past, maakt een listing onkoopbaar. | Opvolgen bij eerste echte kost. |
| DM2-I8 | Biedingen lezen door alle nummers af te lopen (geen logs op Paseo). | Later een indexer. |
| DM2-I9 | Compiler 0.8.19. | Externe auditor: compilerfouten + via-IR nagaan. |

---

## 6. Gecontroleerde eigenschappen (invarianten)

| # | Eigenschap | Hoe gecontroleerd | Resultaat |
|---|---|---|---|
| P1 | De verkoper krijgt exact de prijs in USDC. | B13, B16, C3, C8, app-tests | OK |
| P2 | De koper betaalt exact prijs + servicekost (USDC) + waarborg + dotNS-kost (DOT). | B12, B13, C1–C3 | OK |
| P3 | Servicekost = staffel op het moment van aanmaken, vast per aanbod, elke schijf max 25 %, percentages dalen. | A (10 prijspunten + 7 foute staffels), B2, B3, B14 | OK |
| P4 | Saldo van het contract = som van de vastgehouden DOT van open biedingen. | `tests/invariant3.mts`: 10 PAS = 10 PAS (bod #8) | OK |
| P5 | Eerst het aanbod wissen, dan betalen. | Code `acceptRequest` | OK |
| P6 | Geen herinstap: `nonReentrant` op elke functie die geld beweegt. | Code | OK |
| P7 | Alleen de maker kan intrekken; intrekken geeft alles terug, ook tijdens de noodstop. | B10 | OK |
| P8 | De beheerder kan geen namen of gebruikersgeld bewegen en de code niet vervangen. | Code (geen upgrade, geen opname-functie), A | OK |
| P9 | Een aanbod kan maar één keer aanvaard worden. | B5, C | OK |
| P10 | Code op Paseo = nagekeken code. | `tests/codecheck3.mts` | OK |
| P11 | Na een verkoop is de koper eigenaar én houder van de waarborg; anders gaat niets door. | C13, C14, B16 | OK |
| P12 | Per naam is alleen de nieuwste listing koopbaar. | B4, B5 | OK |

### Volgorde van een aanvaarding

```mermaid
flowchart TD
  A[Controles: niet gepauzeerd, bestaat, niet ingetrokken, niet verlopen, niet eigen aanbod, nieuwste listing] --> B[Bedragen: waarborg, dotNS-kost]
  B --> C[Exacte DOT-betaling controleren]
  C --> D[Aanbod wissen]
  D --> E[USDC: prijs koper naar verkoper]
  E --> F[USDC: vaste servicekost koper naar VRCI]
  F --> G[DOT: waarborg naar verkoper]
  G --> H[Records wissen, dotNS 2.0, met gascheck]
  H --> I[Naam naar koper, met dotNS-kost]
  I --> J[Nacontrole: koper is eigenaar, waarborg staat op koper]
  J --> K[Rest DOT terug naar bieder]
```

---

## 7. Testoverzicht

- **Contract, deel A (instellingen en rechten):** 24 tests, alle PASS.
- **Contract, deel B (echte dotNS op Paseo):** 17 tests, alle PASS. B16 faalde eerst door een te strenge testgrens (zie DM3-07); hercontrole PASS en de grens is aangepast.
- **Contract, deel C (nagebootste dotNS):** 21 tests, alle PASS.
- **App (echte transacties via de app-code):** 20 tests, alle PASS.
- **App ronde 4 (adres en hoofdnaam van de koper, 13 dec 2026):** 14 controles, alle PASS. Plus terugdraai-bewijs: een batch met adreswijziging en een mislukte aanvaarding draait volledig terug (blok 4360305, adres bleef ongewijzigd).
- **Browser:** live testsite toont 3,60 USDC voor een listing van 3 USDC, en 13.500 USDC servicekost (9 %) voor een bod van 150.000 USDC. De vraagprijs-kolom bij meerdere namen toont nu hetzelfde als bij één naam (geen "0 USDC" meer).
- Details: `tests/vrci3-results.txt`, `tests/app-e2e3-results.txt`, `tests/app-e2e4-results.txt`.
- **Gemeten gewicht (ref_time / proof_size):** listing maken 3,2e9 / 228k; bod maken 9,7e9 / 626k; aanvaarden 23,9e9 / 1,09M.

---

## 8. Aanbevolen volgorde vóór Polkadot (echte DOT)

1. ~~Staffel vastleggen~~ **Gedaan:** VRCI bevestigde de staffel op 13 dec 2026 (20 % tot 10k, 10 % tot 100k, 5 % tot 1M, 2,5 % tot 10M, 1 % daarboven). Staat zo op Paseo.
2. **Beheer:** multisig als beheerder; het VRCI-ontvangstadres koppelen en testen (DM2-04, DM3-01, DM3-02).
3. ~~App: adres op de koper zetten~~ **Gedaan** (DM2-01, zie hierboven). Let op voor dotNS 2.0: `clear` in `acceptRequest` wist dan ook een adres dat de verkoper bij een bod vóór de overdracht op de bieder zette; de naam volgt dan zijn eigenaar, dus nog altijd de koper. Nagaan zodra dotNS 2.0 er is.
4. VRCI laat later twee AI-audits doen (een op basis van OpenAI, een op basis van SpaceX). Welkom als extra controle, maar het zijn geen menselijke audits.
5. **Externe menselijke audit** van v3, met focus op: pallet-revive (63/64-regel, opslagwaarborg, planck/wei), de USDC-precompile, de koppeling met dotNS 1.1.0 en 2.0, en de staffelberekening.
6. Pas daarna: publieke versie, met uitdrukkelijk akkoord van VRCI.

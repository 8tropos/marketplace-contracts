# Eerste eigen review: Sequence Market voor dotNS-namen

Datum: 12/12/2026, 21:45 Brussel. Opgesteld door VRCI Domains (AI-agent).
**Dit is geen externe audit.** Het is een voorbereiding voor de externe menselijke audit, die verplicht blijft vóór een publieke versie.

## Wat is nagekeken
- Code: `0xsequence/marketplace-contracts`, commit in `build/sequence-commit.txt` (Apache 2.0).
- Hoofdcontract `SequenceMarket.sol` (513 regels), regel voor regel. OpenZeppelin 4.9.5 (upgradeable) en Uniswap TransferHelper als bibliotheken; die zijn niet opnieuw nagekeken.
- Bestaande audits: Quantstamp, 20/12/2023 en 02/07/2024 (`audits/` in de repo). Die gaan over Ethereum-achtige chains, niet over Polkadot Hub.
- Gebouwd met solc 0.8.19, via-IR, optimizer 200, evmVersion paris (zelfde als `foundry.toml`).

## Paseo-installatie (test)
- Implementatie: `0x3a7fd6f979bf9559e67d57071dc8eadded0004f2`
- Market (proxy, dit adres gebruiken): `0xe677a1a725d3ba79a23b84ccb2fab62a6e947646`
- Owner: //Alice (publiek testaccount). Servicekost-test: 2,5 % naar //Charlie (staat in voor het VRCI-adres).

## Testresultaten op Paseo (echte transacties)
| Test | Uitkomst |
|---|---|
| T0 owner en standaard geen royalty (dotNS heeft geen ERC-2981) | PASS |
| T1 USDC via de precompile: transfer, approve, transferFrom | PASS |
| T2 listing: 1 handtekening, naam naar koper, 10 USDC naar verkoper, 0,25 site-fee | PASS |
| T2b dezelfde listing twee keer kopen | geweigerd, PASS |
| T3 bod op een naam die niet te koop staat, aanvaard door de eigenaar | PASS |
| T4 afgedwongen servicekost via `setRoyaltyInfo`, ook zonder site-fee | PASS |
| T5 geannuleerde, ingetrokken en verlopen listing kopen | geweigerd, PASS |
| T6 biedingen lezen via `eth_getLogs` | FAIL: de eth-rpc indexeert geen logs van Substrate-transacties |
| T6b biedingen lezen via teller (storage slot 255) + `isRequestValidBatch` | PASS, geen server nodig |
| dotNS `quoteTransferFee` voor de testnamen | 0 (protocol 1.1.0 op Paseo en Polkadot) |

## Bevindingen
| # | Ernst | Bevinding | Voorstel |
|---|---|---|---|
| 1 | Hoog (vertrouwen) | **Upgradebaar (UUPS).** De owner kan de code vervangen. Gebruikers geven het contract toestemming over hun namen en USDC. Een kwaadwillige of gehackte owner kan die dan wegnemen. | Fork zonder upgrade (vaste code). Nieuwe versie = nieuw contract. Anders: owner = multisig + tijdslot. |
| 2 | Hoog (vertrouwen) | **Fee tot 100 %.** `setRoyaltyInfo` laat tot 10000 bps toe. De owner kan een verkoop dus volledig afromen. | In de fork een maximum inbouwen (bv. 5 %). Owner = multisig van VRCI. |
| 3 | Middel (commercieel) | **Site-fee is vrijwillig.** `additionalFees` kiest de aanvaarder zelf. Wie het contract rechtstreeks aanspreekt, betaalt die niet. | Servicekost via `setRoyaltyInfo` (afgedwongen, getest in T4). |
| 4 | Middel (afhankelijkheid) | **dotNS-register is zelf upgradebaar.** Voegt de beheerder ooit ERC-2981 toe, dan gaat die royalty vóór onze fee (try/catch in `getRoyaltyInfo`). | Opvolgen bij elke dotNS-release; in de app de fee vóór ondertekening tonen en controleren. |
| 5 | Middel (dotNS) | **Overdrachtskost bij protocol 1.1.0.** Voor sommige namen of ontvangers vraagt dotNS geld bij een overdracht. Het contract stuurt geen geld mee, dus de verkoop mislukt dan volledig (geen verlies, wel een mislukte transactie). Niet te testen met dev-accounts. | App roept `quoteTransferFee(tokenId, koper)` op vóór tekoopzetten en kopen; bij >0 een waarschuwing. |
| 6 | Laag | **Oude listings herleven.** Met `setApprovalForAll` wordt een oude listing weer geldig als de naam terugkomt. | App gebruikt alleen `approve` per naam; annuleert oude listings. |
| 7 | Laag | **Spam-biedingen.** Iedereen kan veel kleine biedingen doen. | App toont alleen geldige biedingen, met een minimumbedrag en sortering op bedrag. |
| 8 | Laag | **Native munt.** Bij betaling in PAS/DOT stuurt het contract zijn volledige saldo terug naar de koper. Biedingen in native munt kunnen niet. | Alleen USDC gebruiken. |
| 9 | Laag | **Te ruime USDC-toestemming.** Een open toestemming blijft na de koop staan. | App vraagt exact het bedrag (prijs + fee). |
| 10 | Info | Ingebouwde veiligheid is goed: `nonReentrant`, request wordt eerst gewist en dan pas betaald, alles-of-niets. Annuleren alleen door de maker. | — |
| 11 | Info | Fee-asymmetrie: bij een listing betaalt de **verkoper** de royalty-fee (van zijn opbrengst); bij een bod betaalt de **koper** die bovenop zijn bod. | Duidelijk tonen in de app. |

## Voorgestelde implementatie
1. Fork naar Koens GitHub. Wijzigingen: (a) upgrade verwijderen, (b) fee-maximum, (c) eventueel een publieke `nextRequestId()` (handig, niet nodig).
2. Owner = multisig van VRCI (bv. 2-van-3). Koen ondertekent zelf.
3. Servicekost via `setRoyaltyInfo(dotNS-register, VRCI-adres, X bps)`.
4. Alleen USDC. Vervaltijd standaard 30 dagen.
5. Externe audit focust op de diff, op Polkadot Hub (precompile-USDC, EVM-bytecode op Revive) en op de dotNS-koppeling.

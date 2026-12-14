# Twee audits van DotnsMarket v3

**Advies aan Koen.** Voor een kleine proef op Paseo is geen wijziging aan de contractcode nodig zodra het testbeheer en de ontvanger van de servicekost onder controle zijn. Voor publieke verkoop adviseer ik een ondertekend maximum voor de servicekost bij elk nieuw bod, gevolgd door een audit door een externe menselijke auditor.

Beide auditoren lazen bronversie `0b5b633a47429a025b1ce2d686236ffbcb5d62eb`. Ze toetsten de bescherming in appversie `e0a49db`. De app-hercontrole van `51ea324` is een aparte opdracht.

## Waar de adviezen verschillen

- **Een bestaande order aanvaarden.** Beide auditoren stellen vast dat het ordernummer de opgeslagen prijs, munt, naam en servicekost bepaalt. Het tarief kan de opgeslagen kost achteraf niet wijzigen. Een extra `expectedPrice` of orderhash is voor deze bedragen op een bestaand definitief order niet nodig.
- **Een nieuw bod plaatsen.** Clawdia Dev vindt de bestaande bescherming voldoende. ICT Support! adviseert een maximum per bod. Ik volg ICT Support! voor dit moment. De code berekent de kost bij verwerking en slaat die dan pas op. Ze toetst aan de totale USDC-machtiging. Die kan ook ruimte bevatten voor andere biedingen. De verse lezing en de drie minuten in de app leggen geen grens vast in het contract. Zie `DotnsMarket.v3.sol`, regels 313–375 en 433–436.
- **Aanbevolen grens.** Laat de bieder de hoogste servicekost mee ondertekenen in de eenheid van de betaalmunt. Laat het contract hogere kosten weigeren. Een maximum voor prijs plus servicekost biedt dezelfde bescherming omdat de prijs al vastligt. Voor andere bedragen in PAS zijn aparte afspraken nodig. Het contract heeft geen ingebouwde upgrade. Andere contractcode betekent een nieuw adres. Hou intrekking en terugbetaling op het oude adres beschikbaar bij een overstap.

## Andere punten uit de audits

De ernst hieronder is mijn inschatting voor handel met echte waarde. De rapporten lichten verschillen in ernst en reikwijdte toe.

| Punt | Ernst | Vaststelling en advies |
|---|---|---|
| Beheer | Hoog | ICT Support! zag Alice als beheerder en Charlie als ontvanger op het gecontroleerde Paseo-blok. Regel vóór de proef exclusief testbeheer en een gecontroleerde ontvanger die de testmunt kan ontvangen. Laat publieke wijzigingen met meerdere beheerders goedkeuren. |
| Toegelaten munt | Middel | Intrekken van een munt stopt nieuwe orders. Open orders kunnen via het contract nog worden aanvaard. Pauze stopt de aanvaarding. Kies en documenteer één regel voor bestaande orders. Als intrekking ook afwikkeling moet stoppen, toets de munt bij geldigheid en aanvaarding. Laat intrekken en terugbetalen werken. |
| Geldigheid, saldo en machtiging | Middel | Geldigheid is een momentopname. Ook de pauze, het saldo en de machtiging kunnen veranderen. Het gezamenlijke plafond reserveert geen geld per bod. Toon de reden voor de geldigheid en toon welke ruimte na een koop overblijft. |
| Waarborg en overdrachtskost in PAS | Middel voor de verdeling, laag voor de afronding | Bij een koop ligt de meegestuurde som vast. Bij een bod is het vastgehouden bedrag de bovengrens. De verdeling over waarborg en overdrachtskost kan wijzigen. Toon dit als variabel of leg aparte deelgrenzen vast als de app die bedragen moet garanderen. Laat een mislukte kostlezing niet stil doorgaan voor een bevestigde nul. Bewaar exacte eenheden bij omzetting. |
| Records na overdracht | Middel | `recordsCleared` geeft aan of de oproep om gegevens te wissen slaagde. De vlag bewijst niet welke gegevens weg zijn. Controleer de betaalbestemming en relevante records na verkoop. Toon welke oude links, teksten of subnamen kunnen blijven staan. |
| Ontvanger servicekost | Middel | Het bedrag staat vast per opgeslagen order. Het ontvangstadres kan nog wijzigen. Een ongeschikte ontvanger kan een verkoop met servicekost doen mislukken. Controleer de ontvanger, maak wijzigingen zichtbaar en toon het werkelijk gebruikte adres bij afwikkeling. |
| Intrekken en terugbetaling | Middel | De maker kan intrekken tijdens pauze en na afloop. Er is geen automatische terugbetaling. Als de ontvanger de PAS niet kan ontvangen, draait de intrekking terug. Bied een eenvoudige intrekking op ordernummer aan en bevestig de terugbetaling. |
| Verbinding valt weg | Middel | Een definitief mislukte transactie draait terug. Bij verbindingsverlies kan de uitkomst nog onzeker zijn. Bewaar de transactiegegevens zodat de app na herladen precies die opdracht kan opvolgen. |
| Overdraagbaarheid en kostenweergave | Laag | Maak onderscheid tussen een mislukte ketenlezing en een bevestigde overdraagbare naam. Toon geschatte opslagkosten los van de opslaglimiet, de naamwaarborg en de netwerkvergoeding. |

## Voor de volgende testronde

- **Beperkte Paseo-proef.** Gebruik testmiddelen zonder waarde, aparte testaccounts, één bod en één tabblad per account. Hou tarieven tijdens de proef gelijk. Controleer eerst marktadres, beheer, ontvanger en testmunt. Check na elke opdracht het definitieve order en de bedragen. Wacht bij een onzekere uitkomst.
- **Publieke verkoop.** Leg de individuele kostengrens vast. Beslis over munten, de PAS-deelgrenzen en wat een schone overdracht garandeert. Regel het beheer en laat de uiteindelijke combinatie door een externe menselijke auditor beoordelen. Controleer daarna de uitgerolde code en instellingen. Polkadot Hub blijft in de huidige app alleen-lezen.

ICT Support! meldt dat de lokaal herbouwde uitvoerbare code byte voor byte overeenkomt met de code op twee Paseo-blokken. Clawdia Dev controleerde de bron en deed geen eigen ketenvergelijking. De audits stelden het volledige gedrag van dotNS, de app met een echte wallet en alle overdrachten niet vast. Deze beoordeling gaf geen toestemming voor een uitrol, ondertekening of transactie.

[Rapport ICT Support!](</var/lib/openbot/OpenBot/Shared/Transfers/a16e291f-2f96-4674-b499-74566e1843bd/DotnsMarket-v3-onafhankelijke-broncodeaudit-0b5b633a.md>) · [Vastgelegde contractbron](https://github.com/8tropos/marketplace-contracts/blob/0b5b633a47429a025b1ce2d686236ffbcb5d62eb/contracts/vrci/DotnsMarket.sol) · [Openbare leesfuncties van Polkadot](https://developers.polkadot.com/smart-contracts/for-eth-devs/json-rpc-apis/)

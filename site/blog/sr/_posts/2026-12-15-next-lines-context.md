---
title: "Zašto Titl više ne šalje lokalnom modelu sledeće redove titlova"
seo_title: "Zašto lokalni LLM ne treba da vidi sledeće redove titlova"
description: "Na 3968 srpskih redova isečenih kao titlovi, sledeći redovi u kontekstu terali su model da ih prevede prerano. Bez njih su svi modeli bolji."
---

*Poslati modelu sledeće redove „samo kao kontekst“ zvuči bezopasno. Proverimo to na 3968 redova i tri modela: <span class="spoiler" tabindex="0">svaki je prevodio lošije</span>.*

Titl pravi titlove za YouTube pomoću Whispera i može da ih prevodi lokalnim jezičkim modelom. Redovi titlova su odlomci govora, često presečeni usred rečenice, pa Titl šalje modelu svaki red zajedno sa 4 prethodna reda i njihovim prevodima.

U režimu „Unapred“ Titl unapred zna šta sledi, pa je slao i 2 sledeća reda, označena kao „Next lines (context only)“. Ideja je bila da model vidi kako se rečenica završava. Od verzije 0.1.34 Titl ih više ne šalje. Ovaj članak objašnjava zašto.

## Šta je pošlo naopako

Model sledeće redove nije tretirao samo kao kontekst. Često je njihov prevod upisivao već u trenutni red. Onda se u sledećem redu dešavala jedna od dve stvari: model je isti tekst prevodio ponovo ili ga je preskakao.

Evo kako Gemma 3 4B prevodi dva uzastopna reda jednog govora iz podataka (prevod na engleski):

| Srpski red | Prikazani prevod |
|---|---|
| da je sve u redu. Napraviću neke greške. Osećam to. Ovo je | it's all in order. I'm going to make some mistakes. I feel it. This is one of those days. I'll wait for people to wake up and then we'll start. |
| jedan od onih dana. Sačekaću da se ljudi popnu pa ćemo početi. | one of those days. I'll wait for people to wake up and then we'll start. |

Gledalac pročita rečenicu pre nego što bude izgovorena, a onda je pročita još jednom.

Gemma 3 12B je grešila na drugi način. Za red koji se završava sa „…Regrutovanje žena koje primaju platu na“ napisala je „positions of teachers and healthcare workers in their own communities“. To je tekst sledeća dva reda. Sam trenutni red ostao je nepreveden.

## Merimo

- **Podaci:** srpski deo skupa [WMT24++](https://huggingface.co/datasets/google/wmt24pp) (Apache-2.0): 960 pasusa u 170 dokumenata iz vesti, govora, društvenih mreža i književnosti, za svaki postoji referenca: engleski original i ruski prevod koji je uradio čovek.
- **Redovi:** svaki pasus je isečen na granicama reči na redove do 84 znaka, kakvi su redovi u Titlu (nasumično ograničenje 20–84 po redu, medijana dužine 42). Tako je dobijeno 3968 redova, a 77% njih se završava usred rečenice.
- **Modeli:** Gemma 3 12B, Gemma 3 4B i TranslateGemma 4B (svi Q4_K_M) u llama.cpp na Apple M4 Max, sa Titlovim promptom i temperaturom 0,2.
- **Dva pokretanja po modelu:** sa 2 sledeća reda i bez njih. Ništa drugo se nije menjalo.
- **Kvalitet:** prevedeni redovi unutar svakog pasusa se spajaju, a dobijeni tekst se poredi sa referentnim prevodom pomoću metrika COMET-22 i chrF++.
- **Istrčavanje:** alat za poravnanje reči (zasnovan na mBERT-u) povezao je svaku prevedenu reč sa srpskim rečima prethodnog, trenutnog i sledećih redova. Red se računa kao istrčao kada bar 3 njegove reči, i bar četvrtina svih reči, pripadaju kasnijim redovima. Posebno se računaju susedni redovi u kojima se ponavljaju 4 uzastopne reči, a u srpskim redovima tog ponavljanja nema.
- **Statistika:** intervali poverenja od 95% i upareni testovi iz 2000 bootstrap uzoraka dokumenata.

Detektor nije savršen, pa je proveren na greške u oba smera. Ugrađeni prevodilac u Chromeu nikada ne vidi sledeći red, a detektor ipak označi oko 3% njegovih redova; to je nivo šuma. Kada je na 545 redova namerno dodat prevod sledećeg reda, detektor je uhvatio 82% njih.

## Rezultati

U svakoj ćeliji: vrednost „sa sledećim redovima“ → „bez njih“.

**Smer prevoda: srpski → engleski**

| Model | Redovi koji istrčavaju | Parovi susednih redova sa 4 iste reči zaredom | COMET-22 | chrF++ | Medijana vremena po redu |
|---|---|---|---|---|---|
| Gemma 3 12B | 14,4% → 3,4% | 6,4% → 0,3% | 0,773 → 0,792 | 54,0 → 54,5 | 1,07 s → 0,86 s |
| Gemma 3 4B | 19,6% → 3,5% | 14,2% → 0,4% | 0,717 → 0,742 | 49,1 → 49,3 | 0,38 s → 0,31 s |
| TranslateGemma 4B | 24,9% → 3,8% | 24,7% → 2,9% | 0,720 → 0,762 | 49,6 → 51,8 | 0,42 s → 0,31 s |

**Smer prevoda: srpski → ruski**

| Model | Redovi koji istrčavaju | Parovi susednih redova sa 4 iste reči zaredom | COMET-22 | chrF++ | Medijana vremena po redu |
|---|---|---|---|---|---|
| Gemma 3 12B | 7,5% → 1,6% | 2,2% → 0,1% | 0,723 → 0,753 | 40,7 → 42,4 | 1,25 s → 1,07 s |
| Gemma 3 4B | 16,4% → 1,8% | 9,5% → 0,8% | 0,652 → 0,683 | 37,7 → 38,5 | 0,42 s → 0,36 s |
| TranslateGemma 4B | 17,6% → 2,6% | 13,9% → 2,3% | 0,682 → 0,713 | 39,0 → 40,0 | 0,47 s → 0,35 s |

Bez sledećih redova istrčavanje pada na nivo šuma kod svih modela, u oba smera. Kvalitet raste po obe metrike, i svaka razlika je statistički značajna osim chrF++ za Gemma 3 4B pri prevodu na engleski. Medijana vremena po redu pada i za 13–26%, jer je prompt kraći i model piše manje.

Modeli 4B su češće istrčavali nego 12B (16–25% redova prema 7–14%). TranslateGemma 4B je ponekad upadala u petlju i ponavljala jednu rečenicu tridesetak puta, dok ne bi dostigla ograničenje dužine.

## Zašto se to dešava

Verovatno objašnjenje, koje nije posebno provereno: u promptu je trenutni red stajao prvi, a sledeći redovi odmah posle njega. Za jezički model najprirodniji nastavak takvog teksta je da nastavi da prevodi. Oznaka „samo kao kontekst“ je slaba instrukcija protiv jakog obrasca.

Greška se i sama pojačava. Svaki prevod se vraća u prompt kao prethodni red. Kada red jednom istrči, model vidi da je sledeći tekst već preveden i onda ga ili ponovi ili izostavi.

## Ispravka

Titl sada pravi kontekst samo od prethodnih redova:

```js
function cueContext(cue) {
  const i = cues.indexOf(cue);
  if (i < 0) return {};
  return {
    before: cues.slice(Math.max(0, i - LLM_CONTEXT_BEFORE), i).map((c) => ({ text: c.src ?? c.text, translation: c.translation || '' })),
  };
}
```

Bloka „Next lines“ više nema u promptu. Ostatak prompta je nepromenjen, pa su brojevi „bez njih“ dobijeni upravo sa promptom koji Titl sada koristi.

## Šta je izgubljeno i šta sledi

Sledeći redovi su ponekad ipak pomagali. U jednom izlaganju red počinje sa „ima svoju priču, sine“, a njegov subjekat, „svako“, nalazi se u prethodnom redu. U prevodu na ruski Gemma 3 12B je sa sledećim redovima napisala „У каждого своя история, сын“ („Svako ima svoju priču, sine“), a bez njih „У неё своя история, сын“ („Ona ima svoju priču, sine“). Ocene pokazuju da su takvi dobici bili manji od štete.

Pokazuju i da ima još prostora. Kada isti modeli prevode cele srpske pasuse na engleski, bez sečenja, chrF++ raste za 1,8 poena kod Gemma 3 12B i za 5,5 kod Gemma 3 4B. Bez sečenja Gemma 3 4B postiže približno isto što i Gemma 3 12B red po red. To je gornja granica, a ne prognoza: pasus sadrži više budućeg teksta nego Titlov prozor unapred. Plan je da se šalje nekoliko redova odjednom i traži isto toliko redova nazad, kako bi model video cele rečenice i ne bi mogao dvaput da napiše isti tekst. Pre objavljivanja to će biti izmereno na istim podacima.

## Ograničenja ovog merenja

- Srpski tekst je ljudski prevod engleskih originala, a ne transkript srpskog govora, i nema grešaka u prepoznavanju.
- Sečenje redova je simulirano, a ne Whisperovo.
- Ruski referentni prevod je urađen sa engleskog, a ne sa srpskog, što je delom razlog zašto su ocene na ruskom niže za sve modele.
- COMET-22 slabo razlikuje sisteme na ovim podacima: neprevedeni srpski tekst već dobija 0,68. Zato su važniji chrF++ i slaganje dve metrike, a rast chrF++ pri prevodu na engleski je mali kod oba Gemma 3 modela.
- Detektorovih 82% izmereno je na sintetičkom istrčavanju (dodat prevod celog sledećeg reda), a nivo šuma na Chromeovom izlazu. Pravo delimično istrčavanje možda hvata ređe.
- Proveren je samo jedan način slanja sledećih redova: kao označena lista odmah posle trenutnog reda. Drugačiji raspored možda radi bolje.
- TranslateGemma 4B je pokrenuta iz GGUF verzije zajednice sa opštim Gemma šablonom za čet (`--no-jinja --chat-template gemma`), a ne sa njenim šablonom za prevod.
- Jedna porodica modela, jedna kvantizacija (Q4_K_M) i jedan izvorni jezik; kvalitet je ocenjen automatski po pasusima, bez ljudske procene.
- Vreme je mereno na računaru koji je delimično bio zauzet, pa su brojevi približni.
- Svaka kombinacija modela i režima pokrenuta je jednom. Ponovno pokretanje sa istim `--seed` daje isti prevod (provereno na jednoj konfiguraciji), ali rasipanje između različitih vrednosti `--seed` nije merena.

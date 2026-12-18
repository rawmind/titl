---
title: "YouTube video nema titlove? Kako da ih ipak dobijete"
seo_title: "YouTube video nema titlove: kako da ih dobijete"
description: "Zašto neki YouTube video snimci nemaju titlove, šta YouTube podešavanja mogu a šta ne, i kako da besplatno dobijete titlove i prevod za bilo koji video."
---

*Nema dugmeta CC ili se titlovi nikad ne pojave? Evo zašto se to dešava, šta prvo da proverite u samom YouTubeu i kako da dobijete titlove i prevod za video koji ih nema.*

## Zašto video nema titlove

YouTube prikazuje titlove samo ako za taj video postoje. Dolaze sa dva mesta: dodaje ih autor ili ih YouTube sam pravi iz govora. Titlova neće biti ako:

- **Autor ih je isključio.** Automatski titlovi mogu da se isključe za jedan video ili za ceo kanal.
- **YouTube ne pravi automatske titlove za taj jezik.** Automatski titlovi postoje samo za deo jezika, pa mnoga predavanja, intervjui i časovi ostaju bez njih.
- **Govor je teško prepoznati:** muzika preko glasa, više ljudi govori istovremeno, bučna prostorija ili duga tišina na početku.
- **Video je nov ili dugačak.** Automatski titlovi se ne pojave odmah posle postavljanja, a neki video snimci ih nikad ne dobiju.
- **U pitanju je prenos uživo.** Titlovi uživo postoje samo za deo prenosa i jezika.

## Prvo proverite podešavanja YouTubea

Pre nego što bilo šta instalirate, proverite da titlovi nisu samo sakriveni:

1. Pritisnite dugme **CC** u plejeru ili taster **C**.
2. Otvorite **Podešavanja (⚙) → Titlovi**. Ako tu vidite jezik, izaberite ga. „(automatski generisano)” znači da ih je napravio sam YouTube.
3. Za drugi jezik izaberite **Automatski prevedi** u istom meniju.

**Automatski prevod radi samo ako video već ima titlove.** Ako meni Titlovi ne postoji ili je prazan, YouTube nema šta da prevede i nijedno podešavanje plejera neće pomoći.

## Titlovi za bilo koji video uz Titl

[Titl](https://rawmind.github.io/titl/sr/) je besplatno Chrome proširenje otvorenog koda koje pravi titlove iz samog zvuka videa, pa mu YouTube titlovi uopšte nisu potrebni. Koristi [Whisper](https://github.com/openai/whisper), otvoreni OpenAI model za prepoznavanje govora koji razume oko 100 jezika. Napravljen je pre svega za srpski.

Po čemu se razlikuje:

- **Radi na vašem računaru.** Zvuk ide u mali pomoćni program na vašem računaru, nikad u servis u oblaku. Nema naloga ni pretplate.
- **Titlovi stižu na vreme.** U režimu unapred Titl pušta nemu kopiju videa nekoliko sekundi ispred, u skrivenoj kartici, pa je svaki red spreman kad se izgovori. Kod prenosa uživo titlovi kasne 3–5 sekundi.
- **Usput i prevodi.** Chromeov ugrađeni prevodilac radi na samom uređaju i zna oko 36 jezika, a možete da koristite i [lokalni AI model](../local-llm-translation/) koji čita prethodne redove kao kontekst. Original i prevod mogu da se prikazuju zajedno, ili samo prevod.
- **Sam prepoznaje jezik govora**, ili ga vi izaberete sa liste.
- **Srpski uvek pišu jednim pismom:** uvek latinica ili uvek ćirilica, nikad mešavina.

![Titl prikazuje srpske titlove sa engleskim prevodom na YouTube videu]({{ '/store/screenshot-1-subtitles.png' | relative_url }})

### Podešavanje

1. [Dodajte Titl u Chrome](https://chromewebstore.google.com/detail/titl/bpapgchpopccpbgbkfldmdmfmddgoeme). Radi i u Edgeu i u Braveu.
2. Instalirajte pomoćni program koji pokreće Whisper:
   - **macOS:** `brew install rawmind/tap/titl && titl install`
   - **Windows:** u PowerShellu `irm https://github.com/rawmind/titl/releases/latest/download/install.ps1 | iex` ili `winget install rawmind.Titl`
   - **Linux:** preuzmite `titl` iz [poslednjeg izdanja](https://github.com/rawmind/titl/releases/latest) i pokrenite `titl install`

   `titl install` preuzima whisper.cpp i model za prepoznavanje govora (0,5–1,6 GB) i povezuje pomoćni program sa vašim pregledačima.
3. Otvorite video, kliknite **Titl → Pokreni titlove** i, ako želite, izaberite jezik prevoda.

Grafička kartica znatno ubrzava rad: Mac sa Apple Silicon čipom ili NVIDIA kartica na Windowsu i Linuxu. Bez nje Titl koristi manji model na procesoru.

## Ako su YouTubeovi automatski titlovi pogrešni

Ponekad automatski titlovi postoje, ali ne vrede mnogo: pogrešne reči, bez interpunkcije ili na pogrešnom jeziku. I tu Titl pomaže. Isključite YouTube titlove dugmetom **CC** i pokrenite Titl. Whisper je često tačniji, naročito za jezike koje YouTube slabo prepoznaje, kao što je srpski, a ako Titl pogrešno prepozna jezik govora, možete ga zadati u podešavanjima.

## Pitanja

**Da li je besplatno?** Da. Titl je otvorenog koda pod MIT licencom.

**Da li se moj zvuk negde šalje?** Ne. Zvuk ostaje na vašem računaru; Titl razgovara samo sa pomoćnim programom na `127.0.0.1`. Pogledajte [politiku privatnosti](https://github.com/rawmind/titl/blob/master/PRIVACY.md).

**Da li radi na drugim sajtovima?** Titl je napravljen za YouTube. Režim uživo može da pravi titlove za zvuk drugih kartica, ali oni kasne nekoliko sekundi.
